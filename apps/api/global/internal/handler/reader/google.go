package reader

import (
	"context"
	"errors"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"golang.org/x/crypto/bcrypt"

	q "folio.local/apps/api/global/internal/repository/queries/reader"
	account "folio.local/apps/api/global/internal/service/reader"
)

type googleProvider interface {
	AuthorizationURL(state, nonce, verifier string) string
	Exchange(ctx context.Context, code, nonce, verifier string) (account.GoogleIdentity, error)
}

func (s service) googleStart(c *gin.Context) {
	var in struct{ Locale, ReturnTo string }
	if c.ShouldBindJSON(&in) != nil {
		fail(c, 400, "invalid_request")
		return
	}
	locale := account.ReaderLocale(in.Locale)
	target := account.ReaderReturnPath(in.ReturnTo, locale)
	var secrets [4]string
	for i := range secrets {
		var err error
		secrets[i], err = randomToken()
		if err != nil {
			unavailable(c)
			return
		}
	}
	state, proof, nonce, verifier := secrets[0], secrets[1], secrets[2], secrets[3]
	ctx := c.Request.Context()
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, q.LockGoogleIssuer); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, q.PurgeGoogleFlows); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, q.IssueGoogleFlow, tokenDigest(state), tokenDigest(proof), nonce, verifier, locale, target)
		if err == nil && tag.RowsAffected() == 0 {
			return errCodeLimited
		}
		return err
	})
	if errors.Is(err, errCodeLimited) {
		fail(c, 429, "try_again")
		return
	}
	if err != nil {
		unavailable(c)
		return
	}
	c.JSON(200, gin.H{"url": s.google.AuthorizationURL(state, nonce, verifier), "proof": proof})
}

func (s service) googleFinish(c *gin.Context) {
	var in struct {
		State, Proof, Code string
		Denied             bool
	}
	result := gin.H{"locale": "en", "returnTo": "/en/me"}
	reject := func(status int, code string) {
		result["error"] = code
		c.JSON(status, result)
	}
	if c.ShouldBindJSON(&in) != nil || !walletNonce.MatchString(in.State) || !walletNonce.MatchString(in.Proof) ||
		len(in.Code) > 4096 || in.Denied == (in.Code != "") {
		reject(400, "expired")
		return
	}
	ctx := c.Request.Context()
	var nonce, verifier, locale, target string
	err := s.db.QueryRow(ctx, q.ConsumeGoogleFlow, tokenDigest(in.State), tokenDigest(in.Proof)).Scan(&nonce, &verifier, &locale, &target)
	if errors.Is(err, pgx.ErrNoRows) {
		reject(400, "expired")
		return
	}
	if err != nil {
		reject(503, "failed")
		return
	}
	result["locale"], result["returnTo"] = locale, target
	active, err := s.activeSession(c)
	if err != nil {
		reject(503, "failed")
		return
	}
	if active {
		reject(409, "conflict")
		return
	}
	if in.Denied {
		reject(400, "cancelled")
		return
	}
	identity, err := s.google.Exchange(ctx, in.Code, nonce, verifier)
	email, ok := parseEmail(identity.Email)
	if err != nil || !ok {
		reject(400, "failed")
		return
	}
	var token string
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		reader, err := resolveGoogle(ctx, tx, identity.Subject, email, identity.Authoritative)
		if err != nil {
			return err
		}
		token, err = newSession(ctx, tx, reader)
		return err
	})
	switch {
	case err == nil:
		result["token"] = token
	case errors.Is(err, pgx.ErrNoRows) && !identity.Authoritative:
		proof, err := s.googleContinuation(ctx, identity.Subject, email)
		if errors.Is(err, errCodeLimited) {
			reject(429, "try_again")
			return
		}
		if err != nil {
			reject(503, "failed")
			return
		}
		result["continuation"] = proof
	case errors.Is(err, errLinked):
		reject(409, "conflict")
		return
	default:
		reject(503, "failed")
		return
	}
	c.JSON(200, result)
}

func resolveGoogle(ctx context.Context, tx pgx.Tx, subject, email string, bind bool) (string, error) {
	if _, err := tx.Exec(ctx, q.LockGoogleSubject, subject); err != nil {
		return "", err
	}
	var id string
	err := tx.QueryRow(ctx, q.FindGoogleReader, subject).Scan(&id)
	if !errors.Is(err, pgx.ErrNoRows) || !bind {
		return id, err
	}
	err = tx.QueryRow(ctx, q.CreateGoogleReader, email, subject).Scan(&id)
	if !errors.Is(err, pgx.ErrNoRows) {
		return id, err
	}

	// The unique email index serializes OTP signups alongside Google signups.
	// Read the winning row under lock and bind only an unchanged, empty subject.
	var existing string
	err = tx.QueryRow(ctx, q.FindGoogleEmailOwner, email).Scan(&id, &existing)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", errLinked
	}
	if err != nil {
		return "", err
	}
	if existing != "" {
		return "", errLinked
	}
	tag, err := tx.Exec(ctx, q.BindGoogleReader, id, subject, email)
	if err == nil && tag.RowsAffected() != 1 {
		return "", errLinked
	}
	return id, err
}

func (s service) googleContinuation(ctx context.Context, subject, email string) (string, error) {
	if !s.mailReady() {
		return "", errors.New("mail unavailable")
	}
	proof, err := randomToken()
	if err != nil {
		return "", err
	}
	code, hash, err := generateCode()
	if err != nil {
		return "", err
	}
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if err := reserveCode(ctx, tx, email, hash); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, q.PurgeGoogleContinuations); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, q.IssueGoogleContinuation, tokenDigest(proof), subject, email, hash)
		return err
	})
	if err != nil {
		return "", err
	}
	if err = s.sendCode(ctx, email, code); err != nil {
		_, _ = s.db.Exec(context.WithoutCancel(ctx), q.InvalidateUndeliveredCode, email, hash)
		return "", err
	}
	return proof, nil
}

func (s service) googleConfirmEmail(c *gin.Context) {
	var in struct{ Proof, Code string }
	if c.ShouldBindJSON(&in) != nil || !walletNonce.MatchString(in.Proof) ||
		len(in.Code) != 6 || strings.Trim(in.Code, "0123456789") != "" {
		fail(c, 400, "invalid_code")
		return
	}
	ctx := c.Request.Context()
	proof := tokenDigest(in.Proof)
	var token string
	var conflict bool
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		var subject, email string
		var digest, attempt []byte
		if err := tx.QueryRow(ctx, q.GoogleContinuation, proof).Scan(&subject, &email, &digest); err != nil {
			return err
		}
		err := tx.QueryRow(ctx, q.AttemptGoogleCode, email, digest).Scan(&attempt)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if bcrypt.CompareHashAndPassword(attempt, []byte(in.Code)) != nil {
			return nil
		}
		tag, err := tx.Exec(ctx, q.ConsumeGoogleContinuation, proof)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return pgx.ErrNoRows
		}
		if _, err := tx.Exec(ctx, q.ConsumeCode, email); err != nil {
			return err
		}
		reader, err := resolveGoogle(ctx, tx, subject, email, true)
		if errors.Is(err, errLinked) {
			conflict = true
			return nil
		}
		if err != nil {
			return err
		}
		token, err = newSession(ctx, tx, reader)
		return err
	})
	switch {
	case conflict:
		fail(c, 409, "conflict")
	case errors.Is(err, pgx.ErrNoRows):
		fail(c, 400, "expired")
	case err != nil:
		unavailable(c)
	case token == "":
		fail(c, 400, "invalid_code")
	default:
		c.JSON(200, gin.H{"token": token})
	}
}
