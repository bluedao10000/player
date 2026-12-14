package config

import (
	"net/url"
	"os"
	"strconv"
	"strings"
)

func WeeklyEnabled() bool { return episodeFeatureEnabled("WEEKLY_ENABLED") }

func RoleplayEnabled() bool { return episodeFeatureEnabled("ROLEPLAY_ENABLED") }

func episodeFeatureEnabled(name string) bool {
	raw := strings.TrimSpace(os.Getenv(name))
	enabled, err := strconv.ParseBool(raw)
	return raw == "" || (err == nil && enabled)
}

func WeeklyPilotWorks() map[string]bool {
	return episodeAllowlist("WEEKLY_PILOT_WORKS")
}

func RoleplayEpisodeEnabled(work, chapter string) bool {
	allowed := RoleplayPilotEpisodes()
	return RoleplayEnabled() && (len(allowed) == 0 || allowed[work+"/"+chapter])
}

func RoleplayPilotEpisodes() map[string]bool {
	return episodeAllowlist("ROLEPLAY_PILOT_EPISODES")
}

func episodeAllowlist(name string) map[string]bool {
	allowed := make(map[string]bool)
	for value := range strings.FieldsSeq(strings.ReplaceAll(os.Getenv(name), ",", " ")) {
		allowed[value] = true
	}
	return allowed
}

func OpsChapterOrigin() *url.URL {
	if os.Getenv("OPS_CHAPTER_CONTENT_URL") == "" {
		return nil
	}
	return episodeContentOrigin("OPS_CHAPTER_CONTENT_URL")
}
func WeeklyContentOrigin() *url.URL { return episodeContentOrigin("WEEKLY_CONTENT_API_URL") }

func RoleplayContentOrigin() *url.URL { return episodeContentOrigin("ROLEPLAY_CONTENT_API_URL") }

func episodeContentOrigin(name string) *url.URL {
	raw := strings.TrimSpace(os.Getenv(name))
	if raw == "" {
		raw = strings.TrimSpace(os.Getenv("CONTENT_API_URL"))
	}
	origin, err := url.Parse(raw)
	if err != nil || (origin.Scheme != "https" && origin.Scheme != "http") || origin.Hostname() == "" ||
		origin.User != nil || origin.ForceQuery || origin.RawQuery != "" || origin.Fragment != "" ||
		(origin.Path != "" && origin.Path != "/") {
		return nil
	}
	origin.Path = ""
	return origin
}
