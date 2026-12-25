package knowledge

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net/http"
	"net/http/httputil"
	"slices"
	"strconv"

	"folio.local/apps/api/content"
	"folio.local/apps/api/internal/config"
	"github.com/gin-gonic/gin"
)

func weeklyUpdatesRelay() gin.HandlerFunc { return WeeklyUpdatesRelay("cn") }

// WeeklyUpdatesRelay accepts only the region bound by the deployment. Never
// forward client-selected or duplicate market parameters to a shared origin.
func WeeklyUpdatesRelay(region string) gin.HandlerFunc {
	target := config.WeeklyContentOrigin()
	unavailable := func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "weekly updates unavailable"})
	}
	if !config.WeeklyEnabled() {
		return unavailable
	}
	pilot := config.WeeklyPilotWorks()
	works := slices.Sorted(maps.Keys(pilot))
	relay := &httputil.ReverseProxy{
		Rewrite: func(request *httputil.ProxyRequest) {
			request.SetURL(target)
			request.Out.Body = nil
			request.Out.ContentLength = 0
			request.Out.TransferEncoding = nil
			request.Out.Header = make(http.Header)
			request.Out.Header["Accept"] = request.In.Header.Values("Accept")
			if len(pilot) == 0 {
				for _, name := range []string{"If-Modified-Since", "If-None-Match"} {
					request.Out.Header[name] = request.In.Header.Values(name)
				}
			}
		},
		ModifyResponse: func(response *http.Response) error {
			response.Header.Del("Set-Cookie")
			if len(pilot) == 0 || response.StatusCode != http.StatusOK {
				return nil
			}
			return filterWeeklyPilot(response, pilot)
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			w.Header().Set("Cache-Control", "no-store")
			http.Error(w, "weekly updates unavailable", http.StatusServiceUnavailable)
		},
	}
	return func(c *gin.Context) {
		if values := c.Request.URL.Query()["region"]; len(values) != 1 || values[0] != region {
			c.Header("Cache-Control", "no-store")
			c.AbortWithStatusJSON(http.StatusBadRequest, gin.H{"error": "invalid weekly region"})
			return
		}
		c.Request.URL.RawQuery = "region=" + region
		if reader := content.ForRoute(c.Request.Context(), content.Weekly); reader != nil {
			reader.Weekly(c.Writer, c.Request, works)
			return
		}
		if target == nil {
			unavailable(c)
			return
		}
		ctx, cancel := readContext(c)
		defer cancel()
		relay.ServeHTTP(c.Writer, c.Request.WithContext(ctx))
	}
}

func filterWeeklyPilot(response *http.Response, pilot map[string]bool) error {
	for _, header := range []string{"ETag", "Last-Modified", "Content-Length"} {
		response.Header.Del(header)
	}
	response.Header.Set("Cache-Control", "no-store")
	response.ContentLength = -1
	if response.Request.Method == http.MethodHead {
		return nil
	}
	var updates struct {
		Items []json.RawMessage `json:"items"`
	}
	defer response.Body.Close()
	if err := json.NewDecoder(io.LimitReader(response.Body, 512<<10)).Decode(&updates); err != nil {
		return err
	}
	if updates.Items == nil {
		return errors.New("invalid weekly updates")
	}
	visible := updates.Items[:0]
	for _, item := range updates.Items {
		var scope struct {
			Work string `json:"work"`
		}
		if err := json.Unmarshal(item, &scope); err != nil {
			return err
		}
		if pilot[scope.Work] {
			visible = append(visible, item)
		}
	}
	updates.Items = visible
	body, err := json.Marshal(updates)
	if err != nil {
		return err
	}
	response.Body = io.NopCloser(bytes.NewReader(body))
	response.ContentLength = int64(len(body))
	response.Header.Set("Content-Length", strconv.Itoa(len(body)))
	return nil
}
