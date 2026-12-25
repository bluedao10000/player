package knowledge

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"

	q "folio.local/apps/api/content/internal/repository/queries/knowledge"
	"github.com/jackc/pgx/v5"
	"golang.org/x/image/webp"
)

type companionRendition struct {
	Kind     string            `json:"kind"`
	MIME     string            `json:"mime"`
	Width    int               `json:"width"`
	Height   int               `json:"height"`
	SHA      string            `json:"sha"`
	Body     []byte            `json:"body"`
	BadgeSHA string            `json:"badge_sha"`
	Metadata map[string]string `json:"metadata"`
}

var errCompanionArtifactRejected = errors.New("companion artwork was not accepted")

func readCompanionXMP(body []byte) (map[string]string, error) {
	if len(body) < 12 || !bytes.Equal(body[:4], []byte("RIFF")) || !bytes.Equal(body[8:12], []byte("WEBP")) ||
		int(binary.LittleEndian.Uint32(body[4:8]))+8 != len(body) {
		return nil, errors.New("invalid WebP container")
	}
	for off := 12; off+8 <= len(body); {
		length := int(binary.LittleEndian.Uint32(body[off+4 : off+8]))
		if length > len(body)-off-8 {
			break
		}
		if string(body[off:off+4]) == "XMP " {
			decoder := xml.NewDecoder(bytes.NewReader(body[off+8 : off+8+length]))
			for {
				token, err := decoder.Token()
				if err != nil {
					return nil, errors.New("missing AIGC XMP value")
				}
				element, ok := token.(xml.StartElement)
				if ok && element.Name.Space == "http://www.tc260.org.cn/ns/AIGC/1.0/" && element.Name.Local == "AIGC" {
					var text string
					if err = decoder.DecodeElement(&text, &element); err != nil {
						return nil, err
					}
					var fields map[string]string
					err = json.Unmarshal([]byte(text), &fields)
					return fields, err
				}
			}
		}
		off += 8 + length + length%2
	}
	return nil, errors.New("missing XMP chunk")
}

func (r companionRendition) validate(originalSHA string, slot, round int, portrait bool) error {
	sizes := map[string][2]int{"phone": {480, 320}, "desktop": {768, 432}, "thumbnail": {240, 160}}
	if portrait {
		sizes = map[string][2]int{"phone": {400, 400}, "desktop": {640, 640}, "thumbnail": {240, 240}}
	}
	sum := sha256.Sum256(r.Body)
	if sizes[r.Kind] != [2]int{r.Width, r.Height} || r.Width == 0 || r.MIME != "image/webp" ||
		len(r.Body) > 1_200_000 || hex.EncodeToString(sum[:]) != r.SHA {
		return errors.New("rendition size, MIME or digest mismatch")
	}
	meta, err := readCompanionXMP(r.Body)
	if err != nil {
		return err
	}
	if meta["Label"] != "1" || meta["ContentProducer"] != "火山引擎方舟 Seedream" ||
		meta["ProduceID"] == "" || meta["ReservedCode1"] != originalSHA || meta["ContentPropagator"] != "Folio 时光" ||
		meta["PropagateID"] != fmt.Sprintf("folio-%d-%d-%s", slot, round, r.Kind) || len(meta) != 7 ||
		len(r.Metadata) != len(meta) {
		return errors.New("rendition AIGC metadata mismatch")
	}
	for k, v := range meta {
		if actual, ok := r.Metadata[k]; !ok || actual != v {
			return errors.New("AIGC metadata differs from readback")
		}
	}
	decoded, err := webp.Decode(bytes.NewReader(r.Body))
	if err != nil {
		return err
	}
	if decoded.Bounds().Dx() != r.Width || decoded.Bounds().Dy() != r.Height {
		return errors.New("decoded dimensions mismatch")
	}
	badge := sha256.New()
	var pixels []byte
	light, dark := 0, 0
	for y := r.Height - 26; y < r.Height; y++ {
		for x := r.Width - 132; x < r.Width; x++ {
			red, green, blue, alpha := decoded.At(x, y).RGBA()
			if alpha != 0xffff {
				return errors.New("rendition badge is transparent")
			}
			pixels = append(pixels, byte(red>>8), byte(green>>8), byte(blue>>8))
			if red>>8 >= 220 && green>>8 >= 220 && blue>>8 >= 220 {
				light++
			}
			if red>>8 <= 42 && green>>8 <= 42 && blue>>8 <= 42 {
				dark++
			}
		}
	}
	_, _ = badge.Write(pixels)
	if light < 40 || dark < 1200 || hex.EncodeToString(badge.Sum(nil)) != r.BadgeSHA {
		return errors.New("visible badge does not match the audited raster")
	}
	return nil
}

func publishCompanionRenditions(ctx context.Context, tx pgx.Tx, j mediaJob, portrait bool, reply mediaReply) error {
	var receipt struct {
		SHA        string
		Renditions []companionRendition
	}
	if err := json.Unmarshal(reply.Result, &receipt); err != nil {
		return fmt.Errorf("%w: %v", errCompanionArtifactRejected, err)
	}
	if !companionDigest.MatchString(receipt.SHA) || len(receipt.Renditions) != 3 {
		return fmt.Errorf("%w: missing original digest or verified renditions", errCompanionArtifactRejected)
	}
	var publicSHA string
	seen := map[string]bool{}
	for _, r := range receipt.Renditions {
		if seen[r.Kind] {
			return fmt.Errorf("%w: duplicate %s rendition", errCompanionArtifactRejected, r.Kind)
		}
		seen[r.Kind] = true
		if err := r.validate(receipt.SHA, j.Slot, j.Round, portrait); err != nil {
			return fmt.Errorf("%w: %s: %v", errCompanionArtifactRejected, r.Kind, err)
		}
		if _, err := tx.Exec(ctx, q.CompanionMediaSaveRendition, r.SHA, j.Slot, r.Kind, r.Width, r.Height, r.Body, r.Metadata); err != nil {
			return err
		}
		if r.Kind == "desktop" {
			publicSHA = r.SHA
		}
	}
	tag, err := tx.Exec(ctx, q.CompanionMediaPublish, j.Slot, j.Round, j.Step, j.Attempt, receipt.SHA, publicSHA)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		return fmt.Errorf("%w: generation or five-field review receipt does not match the active release", errCompanionArtifactRejected)
	}
	return nil
}
