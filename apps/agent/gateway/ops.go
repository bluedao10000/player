package gateway

import (
	"errors"
	"regexp"
)

// Ops is an optional, separately authorized surface of the private Agent.
func OpsCredentials() (token, image string, err error) {
	token = env("FOLIO_AGENT_OPS_TOKEN")
	if token == "" {
		return "", "", nil
	}
	if !validToken.MatchString(token) || token == env("FOLIO_AGENT_TOKEN") || token == env("MAGPIE_API_KEY") {
		return "", "", errors.New("configure an independent FOLIO_AGENT_OPS_TOKEN")
	}
	image = env("MAGPIE_IMAGE_MODEL")
	if len(image) > 128 || !regexp.MustCompile(`^[\w.-]+/[\w.-]+$`).MatchString(image) || image == env("MAGPIE_CONTENT_MODEL") {
		return "", "", errors.New("configure MAGPIE_IMAGE_MODEL for Ops")
	}
	return token, image, nil
}
