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
