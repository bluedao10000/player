package knowledge

import (
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"

	"github.com/gin-gonic/gin"
)

func weeklyUpdatesRelay() gin.HandlerFunc {
	target, err := url.Parse(os.Getenv("CONTENT_API_URL"))
	if err != nil || (target.Scheme != "https" && target.Scheme != "http") || target.Hostname() == "" ||
		target.User != nil || target.ForceQuery || target.RawQuery != "" || target.Fragment != "" ||
		(target.Path != "" && target.Path != "/") {
		return func(c *gin.Context) {
			c.Header("Cache-Control", "no-store")
			c.JSON(http.StatusServiceUnavailable, gin.H{"error": "weekly updates unavailable"})
		}
	}

	target.Path = ""
	relay := &httputil.ReverseProxy{
		Rewrite: func(request *httputil.ProxyRequest) {
			request.SetURL(target)
			request.Out.Body = nil
			request.Out.ContentLength = 0
			request.Out.TransferEncoding = nil
			request.Out.Header = make(http.Header)
			for _, name := range []string{"Accept", "If-Modified-Since", "If-None-Match"} {
				for _, value := range request.In.Header.Values(name) {
					request.Out.Header.Add(name, value)
				}
			}
		},
		ModifyResponse: func(response *http.Response) error {
			response.Header.Del("Set-Cookie")
			return nil
		},
	}
	return func(c *gin.Context) {
		ctx, cancel := readContext(c)
		defer cancel()
		relay.ServeHTTP(c.Writer, c.Request.WithContext(ctx))
	}
}
