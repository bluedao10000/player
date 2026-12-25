package content

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"folio.local/apps/agent/roleplay"
	"folio.local/apps/api/content/internal/testsupport"
)

func TestPublishedListenerGetsOnlyVerifiedReport(t *testing.T) {
	db := testsupport.Database(t)
	ctx := t.Context()
	const work = "enchanter-second-life-tv-2026"
	const chapter = "episode-11"
	const report = "雷恩告诉她，村民信赖的是她一路以来的努力，而非头衔。"
	const paragraph = "玛蒂娜因实力配不上名门出身而自卑，面对村人的期待，她谎称自己是A级冒险者。" + report
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.Exec(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec("INSERT INTO knowledge_content_publications(work,revision,digest,published,sitemap) VALUES ($1,1,'fixture',true,'{}')", work)
	handler := Handler(db, "fixture")
	for _, tc := range []struct {
		name, character, body, state string
		revision                     int
		want                         bool
	}{
		{"already authored", "cast-276938544eab", paragraph, "readable", 1, false},
		{"linked", "cast-276938544eab", paragraph, "readable", 1, true},
		{"changed text", "cast-276938544eab", "莉莉转述。" + report, "readable", 1, false},
		{"different listener", "other", paragraph, "readable", 1, false},
		{"changed revision", "cast-276938544eab", paragraph, "readable", 2, false},
		{"withdrawn", "cast-276938544eab", paragraph, "unavailable", 1, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			knowledge := "null"
			if tc.name == "already authored" {
				knowledge = `[{"kind":"witnessed","text":"原有场景知识"}]`
			}
			exec(`INSERT INTO knowledge_content_pages(work,page,body) VALUES
 ($1,'roleplay/episode-11',jsonb_build_object('work',$1::text,'chapter','episode-11','episode',11,'revision',$2::int,
 'regions',jsonb_build_object('cn','2026-01-01T00:00:00Z'),'scenes',jsonb_build_array(
 jsonb_build_object('id','episode-conversation','character',$3::text,'characterName','玛蒂娜','knowledge',$6::jsonb),
 jsonb_build_object('id','other','character','lily','characterName','莉莉')))),
 ($1,'chapter/episode-11',jsonb_build_object('content_kind','editorial_guide','chapter',
 jsonb_build_object('slug','episode-11','episode',11,'read_state',$4::text),
 'blocks',jsonb_build_array(jsonb_build_object('key','paragraph-1','text',$5::text),
 jsonb_build_object('key','paragraph-2','text','莉莉的计划'))))
 ON CONFLICT (work,page) DO UPDATE SET body=excluded.body`, work, tc.revision, tc.character, tc.state, tc.body, knowledge)
			req := httptest.NewRequest("GET", prefix+"worlds/"+work+"/episodes/"+chapter+"/roleplay?region=cn", nil)
			req.Header.Set("Authorization", "Bearer fixture")
			res := httptest.NewRecorder()
			handler.ServeHTTP(res, req)
			var pub roleplay.Publication
			if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &pub) != nil || len(pub.Scenes) != 2 {
				t.Fatal(res.Code, res.Body)
			}
			s := pub.Scenes[0]
			if tc.name == "already authored" {
				if len(s.Knowledge) != 1 || s.Knowledge[0].Text != "原有场景知识" {
					t.Fatal("overwrote authored knowledge", s.Knowledge)
				}
				return
			}
			if (len(s.Knowledge) > 0) != tc.want || len(pub.Scenes[1].Knowledge) > 0 || strings.Contains(res.Body.String(), "莉莉的计划") {
				t.Fatal(res.Body)
			}
			if !tc.want {
				return
			}
			if len(s.Knowledge) != 1 || s.Knowledge[0] != (roleplay.Knowledge{Kind: "heard", Text: report, Source: "雷恩"}) {
				t.Fatal(s.Knowledge)
			}
			model := roleplay.ModelFunc(func(_ context.Context, system, input string) (string, error) {
				if !strings.Contains(system, report) || !strings.Contains(system, `"source":"雷恩"`) || !strings.Contains(system, "转述大意") || strings.Contains(system, "蓝宝石戒指") || !strings.Contains(input, "蓝宝石戒指") {
					t.Fatal("lost the report or promoted a reader suggestion")
				}
				return "他告诉我，村民信的是我一直以来的努力。原话我记不清了。", nil
			})
			if _, err := roleplay.Turn(ctx, model, s, roleplay.State{Mode: roleplay.Acting}, roleplay.Input{Action: roleplay.Speak, Text: "雷恩当时说了什么？提到了蓝宝石戒指吗？"}, "zh-CN"); err != nil {
				t.Fatal(err)
			}
		})
	}
}
