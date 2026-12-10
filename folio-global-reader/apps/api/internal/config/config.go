// Package config reads process configuration without mutating the environment.
package config

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"anime-agent/api/internal/agentclient"

	"github.com/spf13/viper"
)

// ArchiveDir returns the configured or per-user archive root. If the user
// directory is unavailable, the path is relative and only valid for the legacy
// model-usage outbox. Snapshot callers must propagate the error.
func ArchiveDir() (string, error) {
	if dir := os.Getenv("KNOWLEDGE_ARCHIVE_DIR"); dir != "" {
		return dir, nil
	}
	base, err := os.UserConfigDir()
	return filepath.Join(base, "tidepost", "knowledge-archive"), err
}

// MediaDir is the volume shared with the Agent's media worker.
func MediaDir() string {
	if dir := os.Getenv("FOLIO_MEDIA_DIR"); dir != "" {
		return dir
	}
	return "/media"
}

type API struct{ Host, Port string }
type Sync struct {
	Agents       AgentSettings
	MediaEnabled bool
}

func environment() *viper.Viper {
	v := viper.New()
	v.AutomaticEnv()
	return v
}
func LoadAPI() API {
	v := environment()
	v.SetDefault("API_HOST", "127.0.0.1")
	v.SetDefault("API_PORT", "4311")
	return API{Host: v.GetString("API_HOST"), Port: v.GetString("API_PORT")}
}

// AgentSettings holds the targets owned by one process. Target values are immutable.
type AgentSettings struct {
	scene, producer     agentclient.Target
	monitors            []agentclient.Target
	bearer              string
	independentMonitors bool
}

func (a AgentSettings) String() string               { return "agent settings" }
func (a AgentSettings) GoString() string             { return a.String() }
func (a AgentSettings) Scene() agentclient.Target    { return a.scene }
func (a AgentSettings) Producer() agentclient.Target { return a.producer }
func (a AgentSettings) Bearer() string               { return a.bearer }
func (a AgentSettings) SceneReady() bool             { return a.scene.Configured() && len(a.bearer) >= 32 }
func (a AgentSettings) Monitors() []agentclient.Target {
	return append([]agentclient.Target(nil), a.monitors...)
}
func (a AgentSettings) IndependentMonitors() bool { return a.independentMonitors }

type agentEnvironment struct {
	targets map[agentclient.Lane]agentclient.Target
	keys    map[agentclient.Lane]map[agentclient.Scope]string
	bearer  string
	legacy  agentclient.Target
	strict  bool
	secrets []string
}

var strictLanes = []agentclient.Lane{agentclient.Producer, agentclient.ReaderCN, agentclient.ReaderGlobal}
var scopeNames = map[agentclient.Scope]string{
	agentclient.ReaderSceneScope: "READER_SCENE",
	agentclient.ProducerScope:    "PRODUCER",
	agentclient.UsageScope:       "USAGE",
	agentclient.StatusScope:      "STATUS",
}

func lanePrefix(lane agentclient.Lane) string {
	return "FOLIO_AGENT_" + strings.ToUpper(strings.ReplaceAll(string(lane), "-", "_"))
}

func loadAgentEnvironment() (agentEnvironment, error) {
	e := agentEnvironment{
		targets: make(map[agentclient.Lane]agentclient.Target),
		keys:    make(map[agentclient.Lane]map[agentclient.Scope]string),
		bearer:  os.Getenv("FOLIO_EXPLORATION_TOKEN"),
	}
	e.secrets = []string{e.bearer}
	seen := map[string]bool{e.bearer: true}
	endpoints := make(map[agentclient.Lane]string)
	for _, lane := range strictLanes {
		prefix := lanePrefix(lane)
		endpoint := os.Getenv(prefix + "_URL")
		endpoints[lane] = endpoint
		e.keys[lane] = make(map[agentclient.Scope]string)
		for scope := agentclient.ReaderSceneScope; scope <= agentclient.StatusScope; scope++ {
			name := prefix + "_TOKEN_" + scopeNames[scope]
			value := os.Getenv(name)
			if value == "" {
				continue
			}
			if endpoint == "" || !agentclient.ValidKey(value) || seen[value] ||
				(scope == agentclient.ReaderSceneScope && lane == agentclient.Producer) ||
				(scope == agentclient.ProducerScope && lane != agentclient.Producer) {
				return e, fmt.Errorf("invalid agent setting %s", name)
			}
			e.keys[lane][scope] = value
			e.secrets = append(e.secrets, value)
			seen[value] = true
		}
		e.strict = e.strict || endpoint != ""
	}
	for _, lane := range strictLanes {
		name := lanePrefix(lane) + "_URL"
		endpoint := endpoints[lane]
		if endpoint == "" {
			continue
		}
		target, err := agentclient.NewTarget(lane, endpoint, e.bearer, e.keys[lane], e.secrets...)
		if err != nil {
			return e, fmt.Errorf("invalid agent setting %s", name)
		}
		for _, other := range e.targets {
			if target.SameEndpoint(other) {
				return e, fmt.Errorf("agent lanes share an endpoint: %s and %s", lane, other.Lane())
			}
		}
		e.targets[lane] = target
	}
	if endpoint := os.Getenv("KNOWLEDGE_RESEARCH_URL"); endpoint != "" {
		var err error
		e.legacy, err = agentclient.NewTarget(agentclient.Legacy, endpoint, e.bearer, nil, e.secrets...)
		if err != nil {
			return e, errors.New("invalid agent setting KNOWLEDGE_RESEARCH_URL")
		}
	}
	return e, nil
}

func (e agentEnvironment) require(lane agentclient.Lane, scopes ...agentclient.Scope) (agentclient.Target, error) {
	for _, scope := range scopes {
		if e.keys[lane][scope] == "" {
			return agentclient.Target{}, fmt.Errorf("missing agent setting %s_TOKEN_%s", lanePrefix(lane), scopeNames[scope])
		}
	}
	return e.targets[lane], nil
}

func (e agentEnvironment) aliasesStrict(target agentclient.Target) bool {
	for _, strict := range e.targets {
		if target.SameEndpoint(strict) {
			return true
		}
	}
	return false
}

func (e agentEnvironment) producer(scopes ...agentclient.Scope) (agentclient.Target, error) {
	if e.targets[agentclient.Producer].Configured() {
		return e.require(agentclient.Producer, scopes...)
	}
	if e.aliasesStrict(e.legacy) {
		return agentclient.Target{}, errors.New("legacy producer endpoint aliases a strict agent lane")
	}
	return e.legacy, nil
}

func LoadAPIAgents() (AgentSettings, error) {
	e, err := loadAgentEnvironment()
	if err != nil {
		return AgentSettings{}, err
	}
	a := AgentSettings{bearer: e.bearer}
	lane := agentclient.Lane(os.Getenv("FOLIO_AGENT_READER_LANE"))
	switch lane {
	case "":
		lane = agentclient.ReaderGlobal
	case agentclient.ReaderCN, agentclient.ReaderGlobal:
	default:
		return AgentSettings{}, errors.New("invalid agent setting FOLIO_AGENT_READER_LANE")
	}
	switch {
	case e.targets[lane].Configured():
		if !agentclient.ValidBearer(e.bearer) {
			return AgentSettings{}, errors.New("invalid agent setting FOLIO_EXPLORATION_TOKEN")
		}
		a.scene, err = e.require(lane, agentclient.ReaderSceneScope)
	case len(e.bearer) >= 32 && e.aliasesStrict(e.legacy):
		return AgentSettings{}, errors.New("legacy scene endpoint aliases a strict agent lane")
	case e.legacy.Configured():
		a.scene = e.legacy
	case !e.strict:
		a.scene, err = agentclient.NewTarget(agentclient.Legacy, "http://127.0.0.1:4332", e.bearer, nil, e.secrets...)
	case len(e.bearer) >= 32:
		return AgentSettings{}, errors.New("KNOWLEDGE_RESEARCH_URL is required for legacy scenes during a split rollout")
	}
	if err != nil {
		return AgentSettings{}, err
	}
	a.producer, err = e.producer(agentclient.ProducerScope)
	return a, err
}

func LoadWorkbenchAgent() (agentclient.Target, error) {
	e, err := loadAgentEnvironment()
	if err != nil {
		return agentclient.Target{}, err
	}
	return e.producer(agentclient.ProducerScope)
}

func LoadSync(lane string, once, research bool) (Sync, error) {
	cfg := Sync{MediaEnabled: environment().GetString("MEDIA_WORKER_ENABLED") == "true"}
	if lane != "" && lane != "research" && lane != "media" {
		return cfg, errors.New("episode lane must be research or media")
	}
	if once && !research && lane == "" {
		return cfg, nil
	}
	e, err := loadAgentEnvironment()
	if err != nil {
		return cfg, err
	}
	cfg.Agents.producer, err = e.producer(agentclient.ProducerScope)
	if err != nil {
		return cfg, err
	}
	if (research || lane != "") && !cfg.Agents.producer.Configured() {
		return cfg, errors.New("FOLIO_AGENT_PRODUCER_URL or KNOWLEDGE_RESEARCH_URL is required")
	}
	if research && lane == "" {
		return cfg, nil
	}
	explicit := os.Getenv("FOLIO_AGENT_MONITOR_TARGETS")
	cfg.Agents.independentMonitors = e.strict
	cfg.Agents.monitors, err = e.monitors(lane, explicit)
	return cfg, err
}

func (e agentEnvironment) monitors(role, explicit string) ([]agentclient.Target, error) {
	var lanes []agentclient.Lane
	switch {
	case explicit == "none":
		return nil, nil
	case explicit != "":
		for _, value := range strings.Split(explicit, ",") {
			lanes = append(lanes, agentclient.Lane(strings.TrimSpace(value)))
		}
	case role != "media" || !e.strict:
		for _, lane := range strictLanes {
			if e.targets[lane].Configured() {
				lanes = append(lanes, lane)
			}
		}
		if e.legacy.Configured() && !e.aliasesStrict(e.legacy) {
			lanes = append(lanes, agentclient.Legacy)
		}
	}
	targets := make([]agentclient.Target, 0, len(lanes))
	seen := make(map[agentclient.Lane]bool)
	for _, lane := range lanes {
		if seen[lane] {
			return nil, errors.New("repeated FOLIO_AGENT_MONITOR_TARGETS entry")
		}
		seen[lane] = true
		if lane == agentclient.Legacy {
			if !e.legacy.Configured() || e.aliasesStrict(e.legacy) {
				return nil, errors.New("legacy monitor requires a distinct KNOWLEDGE_RESEARCH_URL")
			}
			targets = append(targets, e.legacy)
			continue
		}
		if lane != agentclient.Producer && lane != agentclient.ReaderCN && lane != agentclient.ReaderGlobal {
			return nil, errors.New("invalid FOLIO_AGENT_MONITOR_TARGETS entry")
		}
		if !e.targets[lane].Configured() {
			return nil, fmt.Errorf("monitor requires %s_URL", lanePrefix(lane))
		}
		target, err := e.require(lane, agentclient.UsageScope, agentclient.StatusScope)
		if err != nil {
			return nil, err
		}
		targets = append(targets, target)
	}
	return targets, nil
}

func LoadCompanionAgent(override string) (agentclient.Target, error) {
	e, err := loadAgentEnvironment()
	if err != nil {
		return agentclient.Target{}, err
	}
	if e.targets[agentclient.Producer].Configured() {
		target, err := e.require(agentclient.Producer, agentclient.ProducerScope, agentclient.UsageScope)
		if err != nil {
			return agentclient.Target{}, err
		}
		if override != "" && !target.MatchesEndpoint(override) {
			return agentclient.Target{}, errors.New("step agent must match the configured producer endpoint")
		}
		return target, nil
	}
	target, err := agentclient.ParseLegacyLoopback(override)
	if err == nil && e.aliasesStrict(target) {
		return agentclient.Target{}, errors.New("step legacy endpoint aliases a strict agent lane")
	}
	return target, err
}

func Database() (url string, verifyOnly bool) {
	v := environment()
	return v.GetString("DATABASE_URL"), v.GetString("KNOWLEDGE_VERIFY_SCHEMA_ONLY") == "true"
}
