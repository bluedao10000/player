package config

import (
	"fmt"
	"reflect"
	"strings"
	"testing"

	"anime-agent/api/internal/agentclient"
)

const fixtureBearer = "fixture-exploration-january-with-32-plus"

func clearAgentEnv(t *testing.T) {
	t.Helper()
	for _, name := range []string{"FOLIO_EXPLORATION_TOKEN", "KNOWLEDGE_RESEARCH_URL", "FOLIO_AGENT_READER_LANE", "FOLIO_AGENT_MONITOR_TARGETS"} {
		t.Setenv(name, "")
	}
	for _, lane := range strictLanes {
		prefix := lanePrefix(lane)
		t.Setenv(prefix+"_URL", "")
		for _, scope := range scopeNames {
			t.Setenv(prefix+"_TOKEN_"+scope, "")
		}
	}
}

func setLane(t *testing.T, lane agentclient.Lane, scopes ...agentclient.Scope) string {
	t.Helper()
	endpoint := "https://" + string(lane) + ".invalid"
	t.Setenv(lanePrefix(lane)+"_URL", endpoint)
	for _, scope := range scopes {
		t.Setenv(lanePrefix(lane)+"_TOKEN_"+scopeNames[scope], "fixture-"+string(lane)+"-"+scopeNames[scope]+"-xxxxxxxxxxxxxxxxxxx")
	}
	return endpoint
}

func monitorLanes(a AgentSettings) []agentclient.Lane {
	var lanes []agentclient.Lane
	for _, target := range a.Monitors() {
		lanes = append(lanes, target.Lane())
	}
	return lanes
}

func TestLegacyAndSplitBusinessBindings(t *testing.T) {
	for _, tc := range []struct {
		name, selection string
		scene, producer agentclient.Lane
	}{
		{"legacy", "", agentclient.Legacy, agentclient.Legacy},
		{"producer only", "", agentclient.Legacy, agentclient.Producer},
		{"CN reader only", "", agentclient.ReaderCN, agentclient.Legacy},
		{"Global and producer", "reader-global", agentclient.ReaderGlobal, agentclient.Producer},
	} {
		t.Run(tc.name, func(t *testing.T) {
			clearAgentEnv(t)
			t.Setenv("KNOWLEDGE_RESEARCH_URL", "http://legacy.invalid/relay")
			t.Setenv("FOLIO_EXPLORATION_TOKEN", fixtureBearer)
			t.Setenv("FOLIO_AGENT_READER_LANE", tc.selection)
			if tc.scene != agentclient.Legacy {
				setLane(t, tc.scene, agentclient.ReaderSceneScope)
			}
			if tc.producer != agentclient.Legacy {
				setLane(t, tc.producer, agentclient.ProducerScope)
			}
			a, err := LoadAPIAgents()
			if err != nil || !a.SceneReady() || a.Scene().Lane() != tc.scene || a.Producer().Lane() != tc.producer ||
				a.Bearer() != fixtureBearer || !a.Producer().Configured() {
				t.Fatalf("incorrect bindings: %v %v", a, err)
			}
		})
	}
	t.Run("no URL", func(t *testing.T) {
		clearAgentEnv(t)
		a, err := LoadAPIAgents()
		if err != nil || a.SceneReady() || a.Producer().Configured() || !a.Scene().MatchesEndpoint("http://127.0.0.1:4312") {
			t.Fatalf("incorrect scene fallback: %v", err)
		}
		t.Setenv("FOLIO_EXPLORATION_TOKEN", fixtureBearer)
		a, err = LoadAPIAgents()
		if err != nil || !a.SceneReady() {
			t.Fatalf("incorrect legacy guard: %v", err)
		}
		setLane(t, agentclient.Producer, agentclient.ProducerScope)
		if _, err = LoadAPIAgents(); err == nil || !strings.Contains(err.Error(), "legacy scenes") {
			t.Fatalf("implicit fallback during split: %v", err)
		}
		t.Setenv("FOLIO_EXPLORATION_TOKEN", "")
		a, err = LoadAPIAgents()
		if err != nil || a.SceneReady() || a.Scene().Configured() {
			t.Fatalf("disabled scene during split: %v", err)
		}
		if _, err := LoadSync("", false, true); err != nil {
			t.Fatalf("strict explicit research: %v", err)
		}
	})
}

func TestMonitorOwnership(t *testing.T) {
	clearAgentEnv(t)
	t.Setenv("KNOWLEDGE_RESEARCH_URL", "http://legacy.invalid")
	for _, role := range []string{"", "research", "media"} {
		cfg, err := LoadSync(role, false, false)
		if err != nil || !reflect.DeepEqual(monitorLanes(cfg.Agents), []agentclient.Lane{agentclient.Legacy}) || cfg.Agents.IndependentMonitors() {
			t.Fatalf("legacy %s: %v", role, err)
		}
	}
	producer := setLane(t, agentclient.Producer, agentclient.ProducerScope, agentclient.UsageScope, agentclient.StatusScope)
	setLane(t, agentclient.ReaderCN, agentclient.UsageScope, agentclient.StatusScope)
	for _, role := range []string{"", "research", "media"} {
		cfg, err := LoadSync(role, false, false)
		want := []agentclient.Lane{agentclient.Producer, agentclient.ReaderCN, agentclient.Legacy}
		if role == "media" {
			want = nil
		}
		if err != nil || !cfg.Agents.IndependentMonitors() || !reflect.DeepEqual(monitorLanes(cfg.Agents), want) {
			t.Fatalf("split %s: %v", role, err)
		}
	}
	t.Setenv("KNOWLEDGE_RESEARCH_URL", producer+"/")
	cfg, err := LoadSync("research", false, false)
	if err != nil || !reflect.DeepEqual(monitorLanes(cfg.Agents), []agentclient.Lane{agentclient.Producer, agentclient.ReaderCN}) {
		t.Fatalf("canonical legacy alias: %v", err)
	}
	setLane(t, agentclient.ReaderGlobal, agentclient.UsageScope, agentclient.StatusScope)
	for _, tc := range []struct {
		explicit string
		want     []agentclient.Lane
	}{
		{"producer,reader-cn", []agentclient.Lane{agentclient.Producer, agentclient.ReaderCN}},
		{"reader-global,producer", []agentclient.Lane{agentclient.ReaderGlobal, agentclient.Producer}},
		{"none", nil},
	} {
		t.Setenv("FOLIO_AGENT_MONITOR_TARGETS", tc.explicit)
		cfg, err := LoadSync("media", false, false)
		if err != nil || !reflect.DeepEqual(monitorLanes(cfg.Agents), tc.want) {
			t.Fatalf("explicit %s: %v", tc.explicit, err)
		}
	}
}

func TestAgentConfigErrorsAreSanitized(t *testing.T) {
	const secret = "fixture-secret-xxxxxxxxxxxxxxxxxxxxxxxx"
	const endpoint = "https://agent.invalid"
	api := func() error { _, e := LoadAPIAgents(); return e }
	sync := func() error { _, e := LoadSync("", false, false); return e }
	for _, tc := range []struct {
		name string
		env  map[string]string
		load func() error
	}{
		{"lane", map[string]string{"FOLIO_AGENT_READER_LANE": secret}, api},
		{"bad URL", map[string]string{"FOLIO_AGENT_PRODUCER_URL": "https://name:" + secret + "@agent.invalid/"}, api},
		{"bad token", map[string]string{"FOLIO_AGENT_PRODUCER_URL": endpoint, "FOLIO_AGENT_PRODUCER_TOKEN_PRODUCER": secret + ","}, api},
		{"only token", map[string]string{"FOLIO_AGENT_PRODUCER_TOKEN_PRODUCER": secret}, api},
		{"missing producer", map[string]string{"FOLIO_AGENT_PRODUCER_URL": endpoint}, api},
		{"missing scene bearer", map[string]string{"FOLIO_AGENT_READER_CN_URL": endpoint, "FOLIO_AGENT_READER_CN_TOKEN_READER_SCENE": secret}, api},
		{"bad bearer", map[string]string{"FOLIO_AGENT_READER_CN_URL": endpoint, "FOLIO_AGENT_READER_CN_TOKEN_READER_SCENE": secret, "FOLIO_EXPLORATION_TOKEN": fixtureBearer + ","}, api},
		{"missing scene key", map[string]string{"FOLIO_AGENT_READER_CN_URL": endpoint, "FOLIO_EXPLORATION_TOKEN": fixtureBearer}, api},
		{"scope reuse", map[string]string{"FOLIO_AGENT_PRODUCER_URL": endpoint, "FOLIO_AGENT_PRODUCER_TOKEN_PRODUCER": secret, "FOLIO_AGENT_PRODUCER_TOKEN_STATUS": secret}, api},
		{"bearer reuse", map[string]string{"FOLIO_AGENT_PRODUCER_URL": endpoint, "FOLIO_AGENT_PRODUCER_TOKEN_PRODUCER": secret, "FOLIO_EXPLORATION_TOKEN": secret}, api},
		{"aliased lanes", map[string]string{"FOLIO_AGENT_PRODUCER_URL": endpoint, "FOLIO_AGENT_READER_CN_URL": "https://AGENT.invalid:443/"}, sync},
		{"explicit legacy alias", map[string]string{"FOLIO_AGENT_PRODUCER_URL": endpoint, "FOLIO_AGENT_PRODUCER_TOKEN_PRODUCER": secret, "KNOWLEDGE_RESEARCH_URL": "https://AGENT.invalid:443/", "FOLIO_AGENT_MONITOR_TARGETS": "legacy"}, sync},
		{"unknown monitor", map[string]string{"FOLIO_AGENT_MONITOR_TARGETS": secret}, sync},
		{"duplicate monitor", map[string]string{"FOLIO_AGENT_MONITOR_TARGETS": "legacy,legacy", "KNOWLEDGE_RESEARCH_URL": endpoint}, sync},
		{"missing monitor URL", map[string]string{"FOLIO_AGENT_MONITOR_TARGETS": "reader-global"}, sync},
		{"missing monitor key", map[string]string{"FOLIO_AGENT_READER_GLOBAL_URL": endpoint, "FOLIO_AGENT_MONITOR_TARGETS": "reader-global"}, sync},
		{"legacy URL", map[string]string{"KNOWLEDGE_RESEARCH_URL": "https://name:" + secret + "@agent.invalid/"}, api},
		{"explicit research needs URL", nil, func() error { _, e := LoadSync("", false, true); return e }},
		{"explicit lane needs URL", nil, func() error { _, e := LoadSync("media", false, false); return e }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			clearAgentEnv(t)
			for name, value := range tc.env {
				t.Setenv(name, value)
			}
			if err := tc.load(); err == nil || strings.Contains(err.Error(), secret) || strings.Contains(err.Error(), fixtureBearer) {
				t.Fatalf("bad or unsafe configuration diagnostic: %v", err)
			}
		})
	}
}

func TestCompanionBinding(t *testing.T) {
	clearAgentEnv(t)
	legacy, err := LoadCompanionAgent("http://localhost:4312/")
	if err != nil || legacy.Strict() {
		t.Fatalf("legacy step: %v", err)
	}
	if _, err := LoadCompanionAgent("https://external.invalid"); err == nil {
		t.Fatal("legacy step accepted a remote host")
	}
	endpoint := setLane(t, agentclient.Producer, agentclient.ProducerScope, agentclient.UsageScope)
	for _, override := range []string{"", endpoint, "https://PRODUCER.invalid:443/"} {
		target, err := LoadCompanionAgent(override)
		if err != nil || !target.Strict() || !target.MatchesEndpoint(endpoint) {
			t.Fatalf("strict step binding %q: %v", override, err)
		}
	}
	if _, err := LoadCompanionAgent("https://other.invalid"); err == nil {
		t.Fatal("strict step accepted another endpoint")
	}
	a, err := LoadAPIAgents()
	if err != nil || strings.Contains(fmt.Sprintf("%v %#v", a, a), "xxxxxxxxxxxx") {
		t.Fatalf("credential formatting: %v", err)
	}
}
