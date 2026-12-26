package reader

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"strings"

	q "folio.local/apps/api/internal/repository/queries/reader"
	"folio.local/apps/api/internal/service/readerquota"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

func (s service) activeSession(c *gin.Context) (bool, error) {
	token, ok := bearer(c)
	if !ok {
		return false, nil
	}
	var id string
	err := s.db.QueryRow(c.Request.Context(), q.AuthenticateSession, tokenDigest(token)).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}

func (s service) requireGuest(c *gin.Context) {
	active, err := s.activeSession(c)
	if err != nil {
		unavailable(c)
	} else if active {
		fail(c, 409, "active_session")
	}
}

func guestDigest(c *gin.Context) []byte {
	token := c.GetHeader("X-Guest-Token")
	if len(token) != 64 || strings.ToLower(token) != token {
		return nil
	}
	if _, err := hex.DecodeString(token); err != nil {
		return nil
	}
	return tokenDigest(token)
}

func guestFailure(c *gin.Context, err error) bool {
	if errors.Is(err, readerquota.ErrGuestExhausted) {
		limit := readerquota.GuestTrialTurns()
		message := fmt.Sprintf("免费试聊 %d 轮已用完，登录后即可保存这段对话并继续聊。", limit)
		if limit == 0 {
			message = "请先登录，再开始对话。"
		}
		c.AbortWithStatusJSON(401, gin.H{"code": "guest_trial_exhausted", "error": message})
		return true
	}
	status := 429
	if errors.Is(err, readerquota.ErrGuestBudget) {
		status = 503
	} else if !errors.Is(err, readerquota.ErrGuestIP) {
		return false
	}
	c.AbortWithStatusJSON(status, gin.H{"code": "guest_trial_unavailable", "error": "当前免登录体验名额已满，登录后即可免费继续对话。"})
	return true
}

// The private Node adapter supplies the address resolved by its trusted proxy
// configuration. Never send an address to PostgreSQL, even as a query argument.
func guestIPHash(ctx context.Context, tx pgx.Tx, c *gin.Context) ([]byte, error) {
	ip := net.ParseIP(c.GetHeader("X-Guest-IP"))
	if ip == nil {
		host, _, _ := net.SplitHostPort(c.Request.RemoteAddr)
		ip = net.ParseIP(host)
	}
	var salt string
	if err := tx.QueryRow(ctx, q.GuestSalt).Scan(&salt); err != nil {
		return nil, err
	}
	return tokenDigest(salt + "/" + ip.String()), nil
}

func (s service) guestSession(c *gin.Context) {
	ctx := c.Request.Context()
	if readerquota.GuestTrialTurns() == 0 {
		guestFailure(c, readerquota.ErrGuestExhausted)
		return
	}
	var id, token string
	if digest := guestDigest(c); digest != nil {
		err := s.db.QueryRow(ctx, q.AuthenticateGuest, digest).Scan(&id)
		if err == nil {
			c.JSON(200, gin.H{"id": id})
			return
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			unavailable(c)
			return
		}
	}
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		ip, err := guestIPHash(ctx, tx, c)
		if err != nil {
			return err
		}
		if err = readerquota.CheckGuestSession(ctx, tx, ip); err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, q.PurgeExpiredGuests); err != nil {
			return err
		}
		token, err = randomToken()
		if err != nil {
			return err
		}
		return tx.QueryRow(ctx, q.CreateGuest, tokenDigest(token), ip).Scan(&id)
	})
	if err != nil {
		if !guestFailure(c, err) {
			unavailable(c)
		}
		return
	}
	c.JSON(200, gin.H{"id": id, "token": token})
}

func (s service) authenticateChat(c *gin.Context) {
	digest := guestDigest(c)
	if digest == nil {
		s.authenticate(c)
		return
	}
	if active, err := s.activeSession(c); err != nil {
		unavailable(c)
		return
	} else if active {
		s.authenticate(c)
		return
	}
	var id string
	err := s.db.QueryRow(c.Request.Context(), q.AuthenticateGuest, digest).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(c, 401, "请重新开始对话。")
		return
	}
	if err != nil {
		unavailable(c)
		return
	}
	if c.Request.Method == "POST" && c.GetHeader("X-Reader-ID") != id {
		fail(c, 409, "你切换了登录账户，请刷新后再试。")
		return
	}
	c.Set("reader", id)
	c.Set("guest", true)
}

func reserveGuestTurn(ctx context.Context, tx pgx.Tx, c *gin.Context, run *string) error {
	ip, err := guestIPHash(ctx, tx, c)
	if err != nil {
		return err
	}
	reader := c.GetString("reader")
	if err := readerquota.ReserveGuestTurn(ctx, tx, reader, ip, run); err != nil {
		return err
	}
	if pack, visitor := packIdentity(c); pack != "" && run != nil && !c.GetBool("reroll") {
		recordPackEvent(ctx, tx, q.PackTurn, pack, visitor, reader, *run)
	}
	return nil
}

func loginSession(c *gin.Context, tx pgx.Tx, id string) (string, error) {
	ctx := c.Request.Context()
	if digest := guestDigest(c); digest != nil {
		var guest string
		if err := tx.QueryRow(ctx, q.AuthenticateGuest, digest).Scan(&guest); err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return "", err
		}
		var claimed bool
		if err := tx.QueryRow(ctx, q.ClaimGuestTrial, digest, id).Scan(&claimed); err != nil {
			return "", err
		}
		if claimed && guest != "" && c.GetHeader("X-Pack-Opt-Out") != "1" {
			recordPackEvent(ctx, tx, q.ClaimPackTurns, guest)
		}
	}
	return newSession(ctx, tx, id)
}

func (s service) guestAllowance(c *gin.Context) {
	if !privateProgressReader(c) {
		return
	}
	if !c.GetBool("guest") {
		c.AbortWithStatus(401)
		return
	}
	var used, credits int
	if err := s.db.QueryRow(c.Request.Context(), q.GuestAllowance, c.GetString("reader")).Scan(&used, &credits); err != nil {
		unavailable(c)
		return
	}
	c.JSON(200, gin.H{"remaining": max(0, readerquota.GuestTrialTurns()-used), "freeCredits": credits, "used": used})
}
