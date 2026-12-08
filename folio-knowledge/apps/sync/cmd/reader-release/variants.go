package main

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	_ "image/png"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/aws/signer/v4"
	_ "golang.org/x/image/webp"
)

const variantPrefix = "published/v1/"
const variantCache = "public, max-age=86400"

var variantWidths = []string{"240", "360", "480", "640", "800", "1200", "1280", "1600"}
var imageSHA = regexp.MustCompile(`^[a-f0-9]{64}$`)
var r2Host = regexp.MustCompile(`^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$`)
var r2Bucket = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$`)

type variants struct {
	endpoint, bucket string
	credentials      aws.Credentials
	signer           *v4.Signer
	client           *http.Client
}

func configureVariants() (*variants, error) {
	bucket := os.Getenv("R2_IMAGE_BUCKET")
	endpoint := os.Getenv("R2_IMAGE_ENDPOINT")
	access := os.Getenv("R2_IMAGE_ACCESS_KEY_ID")
	secret := os.Getenv("R2_IMAGE_SECRET_ACCESS_KEY")
	if bucket == "" && endpoint == "" && access == "" && secret == "" {
		return nil, nil
	}
	url, err := url.Parse(endpoint)
	if err != nil || url.Scheme != "https" || !r2Host.MatchString(url.Host) || url.User != nil ||
		(url.Path != "" && url.Path != "/") || url.RawQuery != "" || url.Fragment != "" ||
		!r2Bucket.MatchString(bucket) || access == "" || secret == "" {
		return nil, errors.New("invalid R2 image endpoint, bucket or credentials")
	}
	return &variants{
		endpoint: strings.TrimRight(endpoint, "/"), bucket: bucket,
		credentials: aws.Credentials{AccessKeyID: access, SecretAccessKey: secret},
		signer:      v4.NewSigner(),
		client: &http.Client{
			Timeout:       20 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}, nil
}

func (v *variants) write(ctx context.Context, sha, width string, data []byte) error {
	key := variantPrefix + sha + "-w" + width + ".webp"
	target := v.endpoint + "/" + v.bucket + "/" + key
	checksum := digest(data)
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, target, bytes.NewReader(data))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "image/webp")
	req.Header.Set("Cache-Control", variantCache)
	req.Header.Set("If-None-Match", "*")
	req.Header.Set("X-Amz-Content-Sha256", checksum)
	req.Header.Set("X-Amz-Meta-Sha256", checksum)
	if err := v.signer.SignHTTP(ctx, v.credentials, req, checksum, "s3", "auto", time.Now()); err != nil {
		return err
	}
	res, err := v.client.Do(req)
	if err != nil {
		return err
	}
	res.Body.Close()
	switch res.StatusCode {
	case http.StatusOK:
		return nil
	case http.StatusPreconditionFailed:
		// A previous attempt may have committed before the receiver got its response.
		existing, err := http.NewRequestWithContext(ctx, http.MethodHead, target, nil)
		if err != nil {
			return err
		}
		empty := digest(nil)
		existing.Header.Set("X-Amz-Content-Sha256", empty)
		if err := v.signer.SignHTTP(ctx, v.credentials, existing, empty, "s3", "auto", time.Now()); err != nil {
			return err
		}
		check, err := v.client.Do(existing)
		if err != nil {
			return err
		}
		check.Body.Close()
		if check.StatusCode == http.StatusOK && check.Header.Get("X-Amz-Meta-Sha256") == checksum {
			return nil
		}
		return fmt.Errorf("R2 object collision: %s", key)
	default:
		return fmt.Errorf("R2 PUT %s: HTTP %d", key, res.StatusCode)
	}
}

func (v *variants) read(ctx context.Context, address, mime string) ([]byte, error) {
	for attempt := 0; ; attempt++ {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
		if err != nil {
			return nil, err
		}
		res, err := v.client.Do(req)
		if err != nil {
			return nil, err
		}
		if res.StatusCode == http.StatusTooManyRequests && attempt < 3 {
			res.Body.Close()
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-time.After(time.Duration(attempt+1) * time.Second):
			}
			continue
		}
		if res.StatusCode != http.StatusOK || (mime != "" && res.Header.Get("Content-Type") != mime) {
			res.Body.Close()
			return nil, fmt.Errorf("image service HTTP %d or invalid content type", res.StatusCode)
		}
		body, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
		res.Body.Close()
		if err != nil {
			return nil, err
		}
		if len(body) == 0 || len(body) > limit {
			return nil, errors.New("invalid image response size")
		}
		return body, nil
	}
}

func (v *variants) prepare(ctx context.Context, origin, sha string, original []byte) error {
	if !imageSHA.MatchString(sha) {
		return fmt.Errorf("invalid published image digest %q", sha)
	}
	base := strings.TrimRight(origin, "/") + "/i/" + sha
	if original == nil {
		var err error
		original, err = v.read(ctx, base, "")
		if err != nil {
			return err
		}
	}
	if digest(original) != sha {
		return errors.New("published original digest mismatch")
	}
	config, sourceFormat, err := image.DecodeConfig(bytes.NewReader(original))
	if err != nil {
		return fmt.Errorf("read published original dimensions: %w", err)
	}
	var previousSize int
	var data []byte
	for _, width := range variantWidths {
		requested, _ := strconv.Atoi(width)
		size := min(requested, config.Width)
		if size != previousSize {
			// Explicit quality selects the publication recipe and bypasses the edge route.
			data, err = v.read(ctx, base+"?format=webp&w="+strconv.Itoa(size)+"&q=82", "image/webp")
			if err != nil {
				return fmt.Errorf("generate %s at width %s: %w", sha, width, err)
			}
			if len(data) < 12 || string(data[:4]) != "RIFF" || string(data[8:12]) != "WEBP" {
				return fmt.Errorf("invalid WebP for %s at width %s", sha, width)
			}
			if size == config.Width && sourceFormat == "webp" && len(original) < len(data) {
				data = original
			}
			previousSize = size
		}
		if err := v.write(ctx, sha, width, data); err != nil {
			return err
		}
	}
	return nil
}

func backfillImages(ctx context.Context, in io.Reader) error {
	v, err := configureVariants()
	if err != nil {
		return err
	}
	if v == nil {
		return errors.New("R2 image configuration is required for backfill")
	}
	origin := os.Getenv("IMAGE_ADMIN_URL")
	if origin == "" {
		origin = imageOrigin
	}
	scanner := bufio.NewScanner(in)
	for scanner.Scan() {
		sha := strings.TrimSpace(scanner.Text())
		if sha == "" {
			continue
		}
		if err := v.prepare(ctx, origin, sha, nil); err != nil {
			return fmt.Errorf("backfill %s: %w", sha, err)
		}
		fmt.Println(sha)
	}
	return scanner.Err()
}
