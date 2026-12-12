import StoreKit
import StoreKitTest
import XCTest

@testable import AnimeApp

final class MembershipTests: XCTestCase {
    @MainActor
    func testBothProductsCarryReaderIdentityThroughPurchase() async throws {
        let bundle = Bundle(for: Self.self)
        let file = try XCTUnwrap(bundle.url(forResource: "Folio", withExtension: "storekit"))
        let session = try SKTestSession(contentsOf: file)
        session.disableDialogs = true
        session.clearTransactions()
        defer { session.clearTransactions() }

        let membership = StoreMembership()
        await membership.load()
        XCTAssertEqual(membership.products.map(\.id), StoreMembership.identifiers)
        let owner = UUID()
        for product in membership.products {
            session.clearTransactions()
            let purchase = try await product.purchase(options: [.appAccountToken(owner)])
            guard case .success(.verified(let transaction)) = purchase else {
                return XCTFail("Expected a verified local transaction for " + product.id)
            }
            XCTAssertEqual(transaction.appAccountToken, owner)
            XCTAssertEqual(transaction.productType, .autoRenewable)
            XCTAssertNotNil(transaction.expirationDate)
            await transaction.finish()
            var restored: [UInt64] = []
            for await result in Transaction.currentEntitlements {
                if case .verified(let entitlement) = result, entitlement.appAccountToken == owner {
                    restored.append(entitlement.id)
                }
            }
            XCTAssertEqual(restored, [transaction.id])
        }
    }
}

final class WeeklyRoleplayTests: XCTestCase {
    func testFollowedEpisodesComeFirstAndUseWatchAndChatStatus() {
        func entry(_ work: String, _ chapter: String, status: String = "aired") -> WeeklyEpisode {
            WeeklyEpisode(work: work, chapter: chapter, workName: work, status: status, episode: 1, airedAt: nil)
        }
        let announced = entry("followed", "announced", status: "scheduled")
        let watched = entry("followed", "watched")
        let unviewed = entry("followed", "unviewed")
        let chatted = entry("followed", "chatted")
        let other = entry("other", "unviewed")
        let sameRank = entry("followed", "same-priority")
        let watchStatus: Set<String> = [watched.id, chatted.id]
        let chatStatus: Set<String> = [chatted.id, announced.id]
        let episodes = [other, announced, watched, unviewed, chatted, sameRank]
        let ordered = WeeklyEpisode.ordered(episodes, following: ["followed"], watched: watchStatus, chatted: chatStatus)
        XCTAssertEqual(ordered.map(\.id), [unviewed, sameRank, chatted, watched, announced, other].map(\.id))
        XCTAssertEqual(chatted.statusLabel(watched: watchStatus, chatted: chatStatus), "已聊过")
        XCTAssertEqual(announced.statusLabel(watched: watchStatus, chatted: chatStatus), "待播出")
    }

    func testGuessAndRevealRequireExactPublishedPrediction() throws {
        let guess = try JSONDecoder().decode(RoleplayGuess.self, from:
            Data(#"{"revision":12,"predictionIndex":1,"note":"I saw the mark."}"#.utf8))
        XCTAssertTrue(guess.matches(revision: 12, predictionIndex: 1))
        XCTAssertFalse(guess.matches(revision: 13, predictionIndex: 1))
        XCTAssertFalse(guess.matches(revision: 12, predictionIndex: 0))
        let reveal = try JSONDecoder().decode(RoleplayReveal.self, from: Data(#"""
            {"sourceChapter":"episode-2","sourceRevision":12,"predictionIndex":1,
             "title":"A guess","outcome":"confirmed","reason":"The mark was visible.","evidence":[]}
            """#.utf8))
        let correct = RoleplayEpisode.Followup(outcome: "confirmed", reason: "reason", chapter: "episode-2",
            revision: 12, predictionIndex: 1, prediction: nil, evidence: [])
        let newRevision = RoleplayEpisode.Followup(outcome: "confirmed", reason: "reason", chapter: "episode-2",
            revision: 13, predictionIndex: 1, prediction: nil, evidence: [])
        let anotherEpisode = RoleplayEpisode.Followup(outcome: "confirmed", reason: "reason", chapter: "episode-1",
            revision: 12, predictionIndex: 1, prediction: nil, evidence: [])
        XCTAssertTrue(reveal.matches(correct))
        XCTAssertFalse(reveal.matches(newRevision))
        XCTAssertFalse(reveal.matches(anotherEpisode))
    }

    func testLegacyAndStructuredEpisodeNotesDecode() throws {
        let episode = try JSONDecoder().decode(RoleplayEpisode.self, from: Data(#"""
            {"episode":1,"status":"aired","watched":true,
             "editorial":{"commentary":[
                {"text":"Old commentary","evidence":[]},
                {"text":"New summary","kind":"hype","hook":"The clock stops","setup":"Prior context",
                 "payoff":"The platform remains closed","sceneId":"ask-june","question":"Did you see it?",
                 "evidence":[],"payoffEvidence":[{"label":"Current scene","url":"/work/test/chapter/episode-1#paragraph-2"}]}
             ]}}
            """#.utf8))
        XCTAssertNil(episode.revision)
        let notes = try XCTUnwrap(episode.editorial?.commentary)
        XCTAssertEqual(notes.first?.text, "Old commentary")
        XCTAssertNil(notes.first?.hook)
        XCTAssertNil(notes.first?.sceneId)
        XCTAssertEqual(notes.last?.sceneId, "ask-june")
        XCTAssertEqual(notes.last?.payoffEvidence?.first?.label, "Current scene")

        let scheduled = try JSONDecoder().decode(WeeklyEpisode.self, from: Data(#"""
            {"work":"serial","chapter":"episode-1","workName":"Serial","episode":1,
             "status":"scheduled","airedAt":"2026-12-12T08:00:00.000Z"}
            """#.utf8))
        XCTAssertNotNil(scheduled.airingDate)
    }
}

final class DiscoveryCatalogTests: XCTestCase {
    private func catalog() throws -> Catalog {
        let data = Data(#"""
            {"items":[
              {"slug":"undated","title":"无年代作品","edition":"试读","intro":"","href":"/work/undated"},
              {"slug":"classic","title":"旧城纪事","edition":"1998 · TV","intro":"阿汐来访，守桥人出门。","href":"/work/classic",
                "characters":[
                  {"slug":"keeper","title":"守桥人","subtitle":"守夜人","href":"/work/classic/character/keeper"},
                  {"slug":"xi","title":"阿汐","subtitle":"旅人","href":"/work/classic/character/xi"}
                ],
                "chapters":[{"slug":"chapter-1","title":"钟楼","subtitle":"卷首","href":"/work/classic/chapter/chapter-1"}]},
              {"slug":"original","title":"港口故事","edition":"原创短篇集 · 小港","intro":"","href":"/work/original"},
              {"slug":"recent","title":"夜航","edition":"2025 TV","intro":"","href":"/work/recent",
                "characters":[{"slug":"xi","title":"阿汐","subtitle":"飞行员","href":"/work/recent/character/xi"}]},
              {"slug":"lead","title":"信号灯","edition":"2026 TV","intro":"","href":"/work/lead"},
              {"slug":"same-year","title":"第二条航线","edition":"2025 TV","intro":"","href":"/work/same-year"}
            ]}
            """#.utf8)
        return try JSONDecoder().decode(Catalog.self, from: data)
    }

    func testDiscoverFeaturedUsesLatestYearAndOriginalEditorialOrder() throws {
        let catalog = try catalog()
        XCTAssertEqual(catalog.featuredWorks.map(\.slug), ["lead", "classic", "original"])
        XCTAssertEqual(catalog.orderedWorks.map(\.slug), ["lead", "recent", "same-year", "classic", "undated", "original"])
        XCTAssertEqual(catalog.matchingWorks("").map(\.slug), catalog.items.map(\.slug))
    }

    func testDirectorySearchScopesEntriesByWorkAndUsesTheirLabels() throws {
        let catalog = try catalog()
        XCTAssertEqual(catalog.matchingWorks("  2025  ").map(\.slug), ["recent", "same-year"])
        XCTAssertEqual(catalog.entryGroups(.character, query: "", work: "classic").first?.entries.map(\.slug),
            ["xi", "keeper"])
        let people = catalog.entryGroups(.character, query: "阿汐", work: nil)
        XCTAssertEqual(people.map(\.work.slug), ["recent", "classic"])
        XCTAssertEqual(catalog.entryGroups(.character, query: "守夜人", work: "classic").first?.entries.first?.slug,
            "keeper")
        XCTAssertTrue(catalog.entryGroups(.character, query: "守夜人", work: "recent").isEmpty)
        XCTAssertEqual(catalog.entryGroups(.chapter, query: "卷首", work: "classic").first?.entries.first?.slug,
            "chapter-1")
    }

    func testAgentPrefersAiredEpisodeThenFeaturedWorkThenCatalog() throws {
        let catalog = try catalog()
        let scheduled = WeeklyEpisode(work: "recent", chapter: "episode-3", workName: "夜航",
            status: "scheduled", episode: 3, airedAt: nil)
        let aired = WeeklyEpisode(work: "classic", chapter: "chapter-1", workName: "旧城纪事",
            status: "aired", episode: 1, airedAt: nil)
        XCTAssertEqual(HomeAgentEntry(episodes: [scheduled, aired], catalog: catalog).page,
            .episodeRoleplay("classic", "chapter-1", "旧城纪事"))
        XCTAssertEqual(HomeAgentEntry(episodes: [scheduled], catalog: catalog).page,
            .exploration(.init(work: "lead", title: "信号灯", edition: "2026 TV")))
        XCTAssertNil(HomeAgentEntry(episodes: [scheduled], catalog: nil).page)
    }

    func testWeeklyRefreshChecksAgeAndCrossingAScheduledAirtime() throws {
        let episode = WeeklyEpisode(work: "classic", chapter: "episode-2", workName: "旧城纪事",
            status: "scheduled", episode: 2, airedAt: "2026-12-12T08:00:00Z")
        let instant = try XCTUnwrap(episode.airingDate)
        let last = instant.addingTimeInterval(-20)
        XCTAssertTrue(WeeklyRefresh.isDue(lastCheck: nil, episodes: [], now: instant))
        XCTAssertFalse(WeeklyRefresh.isDue(lastCheck: last, episodes: [episode],
            now: instant.addingTimeInterval(-1)))
        XCTAssertTrue(WeeklyRefresh.isDue(lastCheck: last, episodes: [episode], now: instant))
        XCTAssertFalse(WeeklyRefresh.isDue(lastCheck: instant, episodes: [episode],
            now: instant.addingTimeInterval(299)))
        XCTAssertTrue(WeeklyRefresh.isDue(lastCheck: instant, episodes: [episode],
            now: instant.addingTimeInterval(300)))
    }
}
