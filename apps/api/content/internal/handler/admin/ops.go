package admin

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/mail"
	"strings"
	"time"
	"unicode"

	"folio.local/apps/agent/roleplay"
	"folio.local/apps/api/content/internal/handler/content"
	"folio.local/apps/api/content/internal/repository/database"
	"folio.local/apps/api/content/internal/repository/queries/ops"
	"folio.local/apps/api/content/internal/service/aiprovider"
	"folio.local/apps/api/content/internal/service/knowledge"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	opsPrefix       = "/internal/ops/"
	sourceBodyLimit = 16 << 20
	editorBodyLimit = 1 << 20
)

type opsHandler struct {
	db        *pgxpool.Pool
	discovery [sha256.Size]byte
	editor    [sha256.Size]byte
}

func Handler(db *pgxpool.Pool, discoveryToken, editorToken string) (http.Handler, error) {
	if !validToken(discoveryToken) || !validToken(editorToken) || discoveryToken == editorToken {
		return nil, errors.New("KNOWLEDGE_DISCOVERY_TOKEN and KNOWLEDGE_EDITOR_TOKEN must be distinct nonempty bearer tokens")
	}
	return opsHandler{db: db, discovery: sha256.Sum256([]byte(discoveryToken)), editor: sha256.Sum256([]byte(editorToken))}, nil
}

func validToken(token string) bool {
	return token != "" && strings.IndexFunc(token, func(r rune) bool {
		return unicode.IsSpace(r) || unicode.IsControl(r)
	}) == -1
}

func (h opsHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.URL.Path == "/healthz" {
		h.health(w, r)
		return
	}
	operation, ok := strings.CutPrefix(r.URL.Path, opsPrefix)
	token, limit, mutation := h.editor, int64(editorBodyLimit), false
	switch operation {
	case "inventory":
	case "ingest":
		limit = sourceBodyLimit
	case "state", "preview", "today-releases", "released-roleplay":
	case "bind", "save", "publish", "publish-japan", "withdraw":
		mutation = true
	default:
		ok = false
	}
	if !ok {
		writeError(w, http.StatusNotFound, "没有此运营接口。")
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		writeError(w, http.StatusMethodNotAllowed, "此运营接口只接受 POST 请求。")
		return
	}
	if operation == "inventory" || operation == "ingest" {
		token = h.discovery
	}
	if !authorized(r.Header.Values("Authorization"), token) {
		w.Header().Set("WWW-Authenticate", "Bearer")
		writeError(w, http.StatusUnauthorized, "运营接口凭据无效。")
		return
	}
	var actor knowledge.OpsActor
	if mutation {
		actor, ok = requestActor(r.Header)
		if !ok {
			writeError(w, http.StatusBadRequest, "需要有效的运营者邮箱和幂等键。")
			return
		}
	}

	r.Body = http.MaxBytesReader(w, r.Body, limit)
	ctx := r.Context()
	var response any
	var err error
	switch operation {
	case "inventory":
		response, err = runOperation(r, func(_ struct{}) (knowledge.OpsInventory, error) {
			return knowledge.ReadOpsInventory(ctx, h.db)
		})
	case "ingest":
		response, err = runOperation(r, func(input knowledge.OpsIngest) (okResponse, error) {
			return okResponse{OK: true}, knowledge.IngestOpsSources(ctx, h.db, input)
		})
	case "bind":
		response, err = runOperation(r, func(input knowledge.OpsBind) (json.RawMessage, error) {
			return knowledge.BindOpsWork(ctx, h.db, actor, input)
		})
	case "today-releases":
		response, err = runOperation(r, func(_ struct{}) (json.RawMessage, error) {
			ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
			defer cancel()
			return database.ReadJSON(ctx, h.db, ops.TodayReleases)
		})
	case "released-roleplay":
		response, err = runOperation(r, func(key knowledge.OpsEpisodeKey) (json.RawMessage, error) {
			if !roleplay.ValidSlug(key.Work) || !roleplay.ValidSlug(key.Chapter) {
				return nil, knowledge.ErrOpsInvalid
			}
			ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
			defer cancel()
			raw, err := content.ReleasedRoleplay(ctx, h.db, key.Work, key.Chapter, false)
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, knowledge.ErrOpsNotFound
			}
			return raw, err
		})
	case "state":
		response, err = runOperation(r, func(input knowledge.OpsEpisodeKey) (knowledge.OpsEditorialState, error) {
			return knowledge.ReadOpsEditorialState(ctx, h.db, input)
		})
	case "save":
		response, err = runOperation(r, func(input knowledge.OpsSave) (json.RawMessage, error) {
			return knowledge.SaveOpsEpisode(ctx, h.db, actor, input)
		})
	case "preview":
		response, err = runOperation(r, func(input previewRequest) (previewResponse, error) {
			return h.preview(ctx, input)
		})
	case "publish-japan":
		response, err = runOperation(r, func(input knowledge.JapanRelease) (json.RawMessage, error) {
			return knowledge.PublishJapan(ctx, h.db, actor, input)
		})
	case "publish":
		response, err = runOperation(r, func(input knowledge.OpsPublish) (json.RawMessage, error) {
			return knowledge.PublishOpsEpisode(ctx, h.db, actor, input)
		})
	case "withdraw":
		response, err = runOperation(r, func(input knowledge.OpsWithdraw) (json.RawMessage, error) {
			return knowledge.WithdrawOpsEpisode(ctx, h.db, actor, input)
		})
	}
	if err != nil {
		respondToError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, response)
}

func authorized(values []string, token [sha256.Size]byte) bool {
	if len(values) != 1 {
		return false
	}
	scheme, value, ok := strings.Cut(values[0], " ")
	if !ok || !strings.EqualFold(scheme, "Bearer") || value == "" {
		return false
	}
	digest := sha256.Sum256([]byte(value))
	return subtle.ConstantTimeCompare(token[:], digest[:]) == 1
}

func requestActor(headers http.Header) (knowledge.OpsActor, bool) {
	emails, keys := headers.Values("X-Folio-Ops-Email"), headers.Values("Idempotency-Key")
	if len(emails) != 1 || len(keys) != 1 {
		return knowledge.OpsActor{}, false
	}
	email, key := strings.TrimSpace(emails[0]), keys[0]
	if len(email) > 254 || len(key) == 0 || len(key) > 255 || strings.IndexFunc(key, func(r rune) bool {
		return r < '!' || r > '~'
	}) >= 0 {
		return knowledge.OpsActor{}, false
	}
	address, err := mail.ParseAddress(email)
	if err != nil || address.Address != email {
		return knowledge.OpsActor{}, false
	}
	return knowledge.OpsActor{Email: strings.ToLower(email), Key: key}, true
}

type okResponse struct {
	OK bool `json:"ok"`
}

func (h opsHandler) health(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		writeError(w, http.StatusMethodNotAllowed, "此接口只接受 GET 请求。")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	// Check the private migration alongside the connection so an unupgraded DB
	// cannot pass readiness.
	var ready bool
	err := h.db.QueryRow(ctx, ops.HasReceipts).Scan(&ready)
	if err != nil || !ready {
		writeError(w, http.StatusServiceUnavailable, "运营数据库尚未就绪。")
		return
	}
	writeJSON(w, http.StatusOK, okResponse{OK: true})
}

var (
	errInvalidJSON  = errors.New("invalid request body")
	errModelMissing = errors.New("editor roleplay model unavailable")
	errModelFailed  = errors.New("editor roleplay model failed")
	errPreviewInput = errors.New("invalid roleplay preview input")
)

func runOperation[T, R any](r *http.Request, apply func(T) (R, error)) (R, error) {
	var input T
	var zero R
	decoder := json.NewDecoder(r.Body)
	var raw json.RawMessage
	if err := decoder.Decode(&raw); err != nil {
		return zero, errors.Join(errInvalidJSON, err)
	}
	if err := decoder.Decode(new(json.RawMessage)); err != io.EOF {
		return zero, errors.Join(errInvalidJSON, err)
	}
	if len(raw) == 0 || raw[0] != '{' {
		return zero, errInvalidJSON
	}
	strict := json.NewDecoder(bytes.NewReader(raw))
	strict.DisallowUnknownFields()
	if err := strict.Decode(&input); err != nil {
		return zero, errInvalidJSON
	}
	return apply(input)
}

type previewRequest struct {
	knowledge.OpsEpisodeKey
	DraftRevision int64  `json:"draftRevision"`
	SceneID       string `json:"sceneId"`
	Question      string `json:"question"`
}

type previewResponse struct {
	Opening      string `json:"opening"`
	Introduction string `json:"introduction,omitempty"`
	Answer       string `json:"answer,omitempty"`
}

func (h opsHandler) preview(ctx context.Context, input previewRequest) (previewResponse, error) {
	var response previewResponse
	publication, intro, err := knowledge.PrepareOpsEpisode(ctx, h.db, input.OpsEpisodeKey, input.DraftRevision)
	if err != nil {
		return response, err
	}
	scene := publication.Scenes[0]
	if input.SceneID != "" {
		var found bool
		scene, found = publication.Scene(input.SceneID)
		if !found {
			return response, errPreviewInput
		}
	}
	response.Opening = scene.Opening
	response.Introduction = intro
	question := strings.TrimSpace(input.Question)
	if question == "" {
		return response, nil
	}
	turn := roleplay.Input{ID: "preview", Action: roleplay.Speak, Text: question}
	if turn.Validate() != nil || turn.Intent() != roleplay.Speak {
		return response, errPreviewInput
	}
	provider, err := aiprovider.PreviewClient(h.db)
	if err != nil {
		return response, errModelMissing
	}
	model := roleplay.ModelFunc(func(ctx context.Context, instructions, prompt string) (string, error) {
		var answer strings.Builder
		err := provider.Stream(ctx, instructions, prompt, func(delta string) error {
			_, err := answer.WriteString(delta)
			return err
		})
		return answer.String(), err
	})
	state, err := roleplay.Turn(ctx, model, scene, roleplay.State{}, turn, "zh-CN")
	if err != nil {
		return response, errModelFailed
	}
	response.Answer = state.Turns[0].Answer
	return response, nil
}

func respondToError(w http.ResponseWriter, err error) {
	var tooLarge *http.MaxBytesError
	switch {
	case errors.As(err, &tooLarge):
		writeError(w, http.StatusRequestEntityTooLarge, "提交内容超过接口大小限制。")
	case errors.Is(err, errInvalidJSON), errors.Is(err, knowledge.ErrOpsInvalid):
		writeError(w, http.StatusBadRequest, "请检查请求内容和修订号。")
	case errors.Is(err, knowledge.ErrOpsInvalidSource):
		writeError(w, http.StatusBadRequest, "来源范围或记录格式无效。")
	case errors.Is(err, knowledge.ErrOpsNotFound):
		writeError(w, http.StatusNotFound, "找不到对应的作品或草稿。")
	case errors.Is(err, knowledge.ErrOpsKeyConflict):
		writeError(w, http.StatusConflict, "此幂等键已用于另一项请求。")
	case errors.Is(err, knowledge.ErrOpsConflict):
		writeError(w, http.StatusConflict, "修订号或作品绑定已变更，请刷新后重试。")
	case errors.Is(err, knowledge.ErrOpsDomesticAired):
		writeError(w, http.StatusUnprocessableEntity, "请核对本集的国内播出时间与来源。")
	case errors.Is(err, knowledge.ErrOpsUnprepared):
		writeError(w, http.StatusUnprocessableEntity, "作品来源或草稿资料未通过校验。请检查正文、场景与依据。")
	case errors.Is(err, errPreviewInput):
		writeError(w, http.StatusUnprocessableEntity, "请选用草稿内的场景，试聊问题最多 1500 字。")
	case errors.Is(err, errModelMissing):
		writeError(w, http.StatusServiceUnavailable, "角色试聊模型未配置或配置无效。")
	case errors.Is(err, errModelFailed):
		writeError(w, http.StatusBadGateway, "角色试聊暂时失败，请稍后再试。")
	default:
		writeError(w, http.StatusInternalServerError, "运营接口暂时无法完成请求。")
	}
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, struct {
		Error string `json:"error"`
	}{message})
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
