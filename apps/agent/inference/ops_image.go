package inference

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"strings"
	"time"
)

const maxReference = 22 << 20

func validPixels(cfg image.Config) bool {
	return cfg.Width > 0 && cfg.Height > 0 && cfg.Width <= 24_000_000/cfg.Height
}

// Keep the existing Ops image contract. Build new upstream payloads so no
// extra form fields, filenames, headers or URLs can slip through validation.
type imageRequest struct {
	Model    string `json:"model"`
	Prompt   string `json:"prompt"`
	Size     string `json:"size"`
	Format   string `json:"output_format"`
	Quality  string `json:"quality"`
	Count    int    `json:"n"`
	Response string `json:"response_format"`
}

func (p imageRequest) valid() bool {
	return p.Model == opsImage && strings.TrimSpace(p.Prompt) != "" && len(p.Prompt) <= 64<<10 &&
		p.Size == "1536x2048" && p.Format == "png" && p.Quality == "high" && p.Count == 1 && p.Response == "b64_json"
}

func opsGeneration(body io.Reader, model string) ([]byte, error) {
	var p imageRequest
	if decodeOpsJSON(body, &p) != nil || !p.valid() {
		return nil, errBadOpsInput
	}
	p.Model = model
	return json.Marshal(p)
}

func opsEdit(body io.Reader, boundary, model string) ([]byte, string, error) {
	reader := multipart.NewReader(body, boundary)
	var output bytes.Buffer
	writer := multipart.NewWriter(&output)
	fields := map[string]string{}
	images := 0
	var imageField string
	for {
		part, err := reader.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, "", errBadOpsInput
		}
		name := part.FormName()
		if name != "image" && name != "image[]" {
			if _, exists := fields[name]; exists || len(fields) >= 7 || part.FileName() != "" {
				return nil, "", errBadOpsInput
			}
			data, err := io.ReadAll(io.LimitReader(part, (64<<10)+1))
			if err != nil || len(data) > 64<<10 {
				return nil, "", errBadOpsInput
			}
			fields[name] = string(data)
			continue
		}
		if images >= 4 || images > 0 && imageField != name || part.Header.Get("Content-Type") != "image/png" || part.FileName() == "" {
			return nil, "", errBadOpsInput
		}
		imageField = name
		images++
		raw, err := io.ReadAll(io.LimitReader(part, maxReference+1))
		if err != nil || len(raw) > maxReference {
			return nil, "", errBadOpsInput
		}
		cfg, err := png.DecodeConfig(bytes.NewReader(raw))
		if err != nil || !validPixels(cfg) {
			return nil, "", errBadOpsInput
		}
		next, err := writer.CreatePart(textproto.MIMEHeader{
			"Content-Disposition": {`form-data; name="` + name + `"; filename="reference.png"`},
			"Content-Type":        {"image/png"},
		})
		if err != nil {
			return nil, "", err
		}
		if _, err = next.Write(raw); err != nil {
			return nil, "", err
		}
	}
	p := imageRequest{Model: fields["model"], Prompt: fields["prompt"], Size: fields["size"], Format: fields["output_format"], Quality: fields["quality"], Count: 1, Response: fields["response_format"]}
	if !p.valid() || fields["n"] != "1" || images == 0 || (images == 1) != (imageField == "image") {
		return nil, "", errBadOpsInput
	}
	fields["model"] = model
	for name, value := range fields {
		if err := writer.WriteField(name, value); err != nil {
			return nil, "", err
		}
	}
	if err := writer.Close(); err != nil {
		return nil, "", err
	}
	return output.Bytes(), writer.FormDataContentType(), nil
}

func writeOpsImage(w http.ResponseWriter, body io.Reader, model string) {
	var result struct {
		Model string `json:"model"`
		Data  []struct {
			Image string `json:"b64_json"`
		} `json:"data"`
	}
	const maxImage = 16 << 20
	const limit = (maxImage+2)/3*4 + 8192
	data, err := io.ReadAll(io.LimitReader(body, limit+1))
	if err != nil || len(data) > limit || json.Unmarshal(data, &result) != nil || result.Model != model || len(result.Data) != 1 {
		w.WriteHeader(http.StatusBadGateway)
		return
	}
	enc := base64.StdEncoding
	if len(result.Data[0].Image)%4 != 0 {
		enc = base64.RawStdEncoding
	}
	raw, err := enc.DecodeString(result.Data[0].Image)
	if err != nil || len(raw) == 0 || len(raw) > maxImage {
		w.WriteHeader(http.StatusBadGateway)
		return
	}
	// Ops retains its existing sharp format/aspect checks and object storage.
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(30 * time.Second))
	result.Model = opsImage
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(result)
}
