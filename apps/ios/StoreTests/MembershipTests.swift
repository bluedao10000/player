import StoreKit
import StoreKitTest
import XCTest

@testable import AnimeApp

final class MembershipTests: XCTestCase {
    func testUnwatchedRecommendationNeverSelectsItsChapter() {
        var target = ExplorationContext(work: "demo", title: "作品", edition: "", chapter: "ten", recommendedEpisode: 10)
        let safe = target.focus(confirmed: false, previous: "nine", previousScene: "gate")
        XCTAssertEqual(safe.chapter, "nine")
        XCTAssertEqual(safe.scene, "gate")
        XCTAssertEqual(target.focus(confirmed: false, previous: "ten", previousScene: "inn").chapter, "")
        XCTAssertEqual(target.focus(confirmed: true, previous: "nine", previousScene: "gate").chapter, "ten")
        target.earlierOnly = true
        XCTAssertEqual(target.focus(confirmed: true, previous: "nine", previousScene: "gate").chapter, "nine")
    }

    func testRetryUsesTheOriginalWorkScopeAndTurnID() throws {
        let question = ExplorationQuestion(question: "你怎么看？", chapter: "", scene: "")
        XCTAssertNil(question.body["retryFailed"])
        let json = #"{"id":"\#(question.id)","question":"你怎么看？","chapter":"first","scene":"","contextKind":"work","answer":"","status":"failed","streamAttempt":1}"#
        let failed = try JSONDecoder().decode(ExplorationTurn.self, from: Data(json.utf8))
        XCTAssertTrue(failed.canRetry)
        let retry = ExplorationQuestion.retry(failed)
        XCTAssertEqual(retry.id, question.id)
        XCTAssertEqual(retry.body["chapter"] as? String, "")
        XCTAssertEqual(retry.body["retryFailed"] as? Bool, true)
        let exhausted = json.replacingOccurrences(of: ":1}", with: ":2}")
        XCTAssertFalse(try JSONDecoder().decode(ExplorationTurn.self, from: Data(exhausted.utf8)).canRetry)
    }

    func testConversationStreamHandlesUTF8ReplaysAndCorrections() throws {
        var stream = ExplorationStream(id: "turn")
        XCTAssertFalse(try stream.consume("stage", data: #"{"stage":"check","attempt":1}"#))
        XCTAssertEqual(stream.stage, "check")
        let start = #"{"attempt":1,"delta":"她","fromByte":0}"#
        for _ in 0..<2 { XCTAssertFalse(try stream.consume("delta", data: start)) }
        XCTAssertFalse(try stream.consume("delta", data: #"{"attempt":1,"delta":"来了...[[FO","fromByte":3}"#))
        XCTAssertEqual(stream.answer, "她来了……")
        XCTAssertFalse(try stream.consume("checkpoint", data: #"{"attempt":1,"answer":"她还没来…"}"#))
        XCTAssertEqual(stream.answer, "她还没来……")
        XCTAssertFalse(try stream.consume("snapshot", data: #"{"turn":{"streamAttempt":2,"answer":"等等。"}}"#))
        XCTAssertFalse(try stream.consume("checkpoint", data: #"{"attempt":1,"answer":"旧的"}"#))
        XCTAssertEqual(stream.answer, "等等。")
        XCTAssertTrue(try stream.consume("done", data: "{}"))
        XCTAssertThrowsError(try stream.consume("delta", data: "{"))
        XCTAssertEqual(ConversationCopy.prose(" 3.14…〔c2〕\n\n \n\n等一下...[[FOLLOWUPS]]问题"), "3.14……\n\n等一下……")
    }

    @MainActor
    func testBothProductsCarryReaderIdentityThroughPurchase() async throws {
        let bundle = Bundle(for: Self.self)
        let file = try XCTUnwrap(bundle.url(forResource: "Folio", withExtension: "storekit"))
        print("StoreKitTest: starting local session")
        let session = try SKTestSession(contentsOf: file)
        session.disableDialogs = true
        session.clearTransactions()
        defer { session.clearTransactions() }

        let membership = StoreMembership()
        await membership.load()
        print("StoreKitTest: loaded \(membership.products.count) subscription products")
        XCTAssertEqual(membership.products.map(\.id), StoreMembership.identifiers)
        XCTAssertEqual(membership.products.count, 2)
        let owner = UUID()
        for product in membership.products {
            session.clearTransactions()
            let transaction: StoreKit.Transaction
            if #available(iOS 18.0, *), ProcessInfo.processInfo.environment["FOLIO_STOREKIT_HEADLESS"] == "1" {
                // Hosted simulators may have no foreground purchase window. Verify
                // the test transaction through StoreKit, including its reader token.
                print("StoreKitTest: simulating \(product.id)")
                let simulated = try await session.buyProduct(identifier: product.id, options: [.appAccountToken(owner)])
                guard case .verified(let verified)? = await Transaction.latest(for: product.id) else {
                    return XCTFail("Expected a verified test transaction for " + product.id)
                }
                XCTAssertEqual(verified.id, simulated.id)
                transaction = verified
            } else {
                let purchase = try await product.purchase(options: [.appAccountToken(owner)])
                guard case .success(.verified(let verified)) = purchase else {
                    return XCTFail("Expected a verified local transaction for " + product.id)
                }
                transaction = verified
            }
            print("StoreKitTest: verified \(product.id)")
            XCTAssertEqual(transaction.productID, product.id)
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

final class ReaderActivityTests: XCTestCase {
    private func conversation(_ session: String, chapter: String = "episode-1", at time: Int64) -> ActivityConversation {
        ActivityConversation(kind: "roleplay", work: "serial", sessionId: session, updatedAt: time,
            chapter: chapter, scene: "market", revision: 12, episode: 1, characterName: "猫猫")
    }

    private func guess(index: Int, chapter: String = "episode-1", revision: Int64 = 12, at time: Int64) -> ActivityGuess {
        ActivityGuess(work: "serial", chapter: chapter, revision: revision, updatedAt: time,
            predictionIndex: index, episode: 1, revealChapter: "episode-2", revealEpisode: 2, watched: false)
    }

    func testRefreshReplacesOldRowsAndRetainsTheRefetchedTail() throws {
        let ended = conversation("ended", at: 30)
        let retained = conversation("retained", at: 10)
        let oldGuess = guess(index: 0, at: 20)
        let old = ReaderActivityPage(conversations: [ended, retained], guesses: [oldGuess], nextCursor: "old")
        let newlyOpened = conversation("new", at: 50)
        let newGuess = guess(index: 1, at: 40)
        let first = ReaderActivityPage(conversations: [newlyOpened], guesses: [newGuess], nextCursor: "new")
        let older = ReaderActivityPage(conversations: [retained], guesses: [oldGuess], nextCursor: nil)
        let refreshed = old.updated(with: first.appending(older), more: false)
        XCTAssertEqual(refreshed.conversations, [newlyOpened, retained])
        XCTAssertEqual(refreshed.guesses, [newGuess])
        XCTAssertNil(refreshed.nextCursor)

        let nextPage = ReaderActivityPage(conversations: [conversation("retained", chapter: "episode-2", at: 5)],
            guesses: [], nextCursor: "more")
        let paginated = refreshed.updated(with: nextPage, more: true)
        XCTAssertEqual(paginated.conversations.count, 3)
        XCTAssertEqual(paginated.nextCursor, "more")
    }

    func testRoleplayRestorationRequiresExactRoomAndSafeCurrentScene() throws {
        let row = conversation("original", at: 20)
        XCTAssertEqual(row.page(title: "作品"), .resumeConversation(row, "作品"))
        let scene = RoleplayEpisode.Scene(id: "market", characterName: "猫猫", label: "市集", prompt: "去看看？",
            readerIdentity: nil, character: nil)
        func episode(status: String = "aired", watched: Bool = true, revision: Int64 = 12,
                     entries: [RoleplayEpisode.Scene]) -> RoleplayEpisode {
            RoleplayEpisode(episode: 1, status: status, watched: watched, revision: revision,
                entries: entries, sessions: nil, editorial: nil)
        }
        func room(id: String = "original", mode: String = "acting", revised: Bool = false) -> RoleplaySession {
            RoleplaySession(id: id, state: .init(mode: mode, turns: []), entry: scene, opening: nil,
                evidence: nil, predictions: nil, revisionChanged: revised)
        }
        XCTAssertNoThrow(try row.validateRoleplayEpisode(episode(entries: [scene])))
        XCTAssertThrowsError(try row.validateRoleplayEpisode(episode(status: "scheduled", entries: [scene])))
        XCTAssertThrowsError(try row.validateRoleplayEpisode(episode(watched: false, entries: [scene])))
        XCTAssertThrowsError(try row.validateRoleplayEpisode(episode(revision: 13, entries: [scene])))
        XCTAssertThrowsError(try row.validateRoleplayEpisode(episode(entries: [])))
        XCTAssertNoThrow(try row.validateRoleplayRoom(room(mode: "checking")))
        XCTAssertThrowsError(try row.validateRoleplayRoom(room(id: "same-scene-other-room")))
        XCTAssertThrowsError(try row.validateRoleplayRoom(room(mode: "ended")))
        XCTAssertThrowsError(try row.validateRoleplayRoom(room(revised: true)))
    }

    func testRevealNeverUsesAnAdjacentGuess() throws {
        let row = guess(index: 1, at: 100)
        XCTAssertEqual(row.page(title: "作品"), .guessDetail(row, "作品"))
        let result = RoleplayReveal(sourceChapter: row.chapter, sourceRevision: row.revision,
            predictionIndex: row.predictionIndex, title: "猜想", outcome: "confirmed", reason: "理由",
            myNote: "我的理由", evidence: [.init(label: "出处", url: "/work/serial/chapter/episode-2", quote: "引文")])
        XCTAssertTrue(result.matches(row))
        XCTAssertEqual(result.evidence.first?.quote, "引文")
        XCTAssertFalse(result.matches(guess(index: 0, at: 100)))
        XCTAssertFalse(result.matches(guess(index: 1, chapter: "different-chapter", at: 100)))
        XCTAssertFalse(result.matches(guess(index: 1, revision: 13, at: 100)))
    }

    func testSessionDraftsFollowTheRoomAndOwnerAcrossEntryPoints() {
        func location(_ owner: String = "account/", guest: Bool = false,
                      base: String = "exploration/serial/chapter", scope: String = "exploration/serial",
                      session: String? = "a") -> ChatDraftLocation {
            ChatDraftLocation(owner: owner, legacyOwner: guest ? "guest/" : owner,
                base: base, scope: scope, guest: guest, session: session)
        }
        let fromChapter = location()
        let fromActivity = location(base: "exploration/serial/activity")
        let newSession = location(session: "b")
        XCTAssertEqual(fromChapter.key, fromActivity.key)
        XCTAssertNotEqual(fromChapter.key, newSession.key)
        XCTAssertFalse(fromChapter.canMove(to: newSession))
        XCTAssertFalse(fromChapter.canMove(to: location("other-account/")))
        XCTAssertTrue(location(session: nil).canMove(to: fromChapter))

        let guest = location("guest/trial/id/", guest: true)
        XCTAssertTrue(guest.canMove(to: fromChapter))
        XCTAssertFalse(guest.canMove(to: newSession))
        XCTAssertFalse(guest.canMove(to: location("guest/trial/next/", guest: true)))
        XCTAssertFalse(guest.canMove(to: location("guest/", guest: true, session: nil)))

        let roleplay = location(base: "roleplay/serial/ep-1/scene", scope: "roleplay/serial/ep-1")
        let otherRoom = location(base: "roleplay/serial/ep-1/scene", scope: "roleplay/serial/ep-1", session: "b")
        XCTAssertFalse(roleplay.canMove(to: otherRoom))
        XCTAssertNotEqual(roleplay.key, otherRoom.key)
    }

    func testEpisodeCompanionUsesOnlyItsConfirmedChapter() {
        let companion = ExplorationContext.episodeCompanion(
            work: "serial", title: "作品", edition: "", chapter: "episode-2", episode: 2)
        XCTAssertNil(companion.person)
        XCTAssertNil(companion.initialPrompt)
        XCTAssertNil(companion.session)
        let locked = companion.focus(confirmed: false, previous: "episode-3", previousScene: "ending")
        XCTAssertEqual(locked.chapter, "")
        XCTAssertEqual(locked.scene, "")
        let open = companion.focus(confirmed: true, previous: "episode-3", previousScene: "ending")
        XCTAssertEqual(open.chapter, "episode-2")
        XCTAssertEqual(open.scene, "")
        XCTAssertTrue(companion.ownsCompanionScope(chapter: "episode-2", scene: "", contextKind: "chapter"))
        XCTAssertFalse(companion.ownsCompanionScope(chapter: "episode-3", scene: "", contextKind: "chapter"))
        XCTAssertFalse(companion.ownsCompanionScope(chapter: "episode-2", scene: "", contextKind: "work"))
        XCTAssertFalse(companion.ownsCompanionScope(
            chapter: "episode-2", scene: "ending", contextKind: "chapter"))
        let aired = RoleplayEpisode(episode: 2, status: "aired", watched: true, revision: nil,
            entries: nil, sessions: nil, editorial: nil)
        let unwatched = RoleplayEpisode(episode: 2, status: "aired", watched: false, revision: nil,
            entries: nil, sessions: nil, editorial: nil)
        let wrongEpisode = RoleplayEpisode(episode: 3, status: "aired", watched: true, revision: nil,
            entries: nil, sessions: nil, editorial: nil)
        XCTAssertTrue(companion.confirmsEpisode(aired))
        XCTAssertFalse(companion.confirmsEpisode(unwatched))
        XCTAssertFalse(companion.confirmsEpisode(wrongEpisode))
    }

    func testRoleplayDecodesLegacyAndExpressiveRepliesAndMarksOnlyStageAdvances() throws {
        let json = """
        {"id":"room","revisionChanged":false,"state":{"mode":"acting","turns":[
            {"id":"old","answer":"嗯。"},
            {"id":"first","answer":"你看见了？","stage":"guarded"},
            {"id":"second","answer":"先坐吧。","mood":"warm","cue":"把茶推到桌边","stage":"wavering"},
            {"id":"third","answer":"不烫了。","stage":"wavering"},
            {"id":"fourth","answer":"我舍不得。","stage":"open","rerollId":"alternate"},
            {"id":"fifth","answer":"喝吧。","stage":"open"}
        ]}}
        """
        let room = try JSONDecoder().decode(RoleplaySession.self, from: Data(json.utf8))
        let legacy = room.exchanges[0]
        XCTAssertNil(legacy.cue)
        XCTAssertNil(legacy.mood)
        XCTAssertNil(legacy.stage)
        let reply = room.exchanges[2]
        XCTAssertEqual(reply.answer, "先坐吧。")
        XCTAssertEqual(reply.mood, "warm")
        XCTAssertEqual(reply.cue, "把茶推到桌边")
        XCTAssertEqual(reply.stage, "wavering")
        XCTAssertEqual(room.milestones, ["second": "态度松动", "fourth": "卸下心防"])
    }

    func testRoleplayHighlightOnlyIncludesEarlierInCharacterLines() throws {
        let json = """
        {"id":"room","revisionChanged":false,"state":{"mode":"acting","turns":[
          {"id":"1","text":"私人问题","answer":"守到天亮。","cue":"放下纸"},
          {"id":"2","mode":"analysis","answer":"不应分享"},
          {"id":"3","mode":"acting","rerollId":"new","text":"换我来？","answer":"你来关。"},
          {"id":"4","answer":"明天见。"}
        ]}}
        """
        let room = try JSONDecoder().decode(RoleplaySession.self, from: Data(json.utf8))
        let card = try XCTUnwrap(RoleplayHighlight(room: room, through: room.exchanges[2]))
        XCTAssertEqual(card.current.id, "new")
        XCTAssertEqual(card.question, "换我来？")
        XCTAssertEqual(card.earlier.map(\.line), ["守到天亮。"])
        XCTAssertEqual(card.earlier.first?.cue, "放下纸")
        XCTAssertNil(RoleplayHighlight(room: room, through: room.exchanges[1]))
    }

    func testFirstKnownStageIsBaselineAndOnlyEndedSessionsAreClosed() throws {
        func room(_ mode: String) throws -> RoleplaySession {
            let json = """
            {"id":"room","revisionChanged":false,"state":{"mode":"\(mode)","turns":[
                {"id":"old","answer":"嗯。"},
                {"id":"first","answer":"先坐吧。","stage":"wavering"},
                {"id":"second","answer":"我舍不得。","stage":"open"}
            ]}}
            """
            return try JSONDecoder().decode(RoleplaySession.self, from: Data(json.utf8))
        }
        XCTAssertEqual(try room("acting").milestones, ["second": "卸下心防"])
        XCTAssertTrue(try room("new-mode").canSpeak)
        XCTAssertFalse(try room("ended").canSpeak)
    }

    func testRerollRequiresTheLatestCompletedReplyAndTheSameOperationReceipt() throws {
        let older = RoleplaySession.Turn(id: "old", text: "First", answer: "One")
        let latest = RoleplaySession.Turn(id: "target", text: "Second", answer: "Two")
        let aside = RoleplaySession.Turn(id: "aside", text: "Where is that from?", answer: nil)
        func room(id: String = "room", turns: [RoleplaySession.Turn], available: Bool? = true) -> RoleplaySession {
            RoleplaySession(id: id, state: .init(mode: "acting", turns: turns), entry: nil, opening: nil,
                evidence: nil, predictions: nil, revisionChanged: false, rerollAvailable: available)
        }
        let original = room(turns: [older, latest, aside])
        XCTAssertEqual(original.rerollTarget?.id, latest.id)
        XCTAssertNil(room(turns: [older, latest], available: nil).rerollTarget)
        let operation = RoleplayReroll(id: "request-id", targetID: latest.id)
        XCTAssertEqual(operation.body, ["id": "request-id", "action": "reroll", "targetId": "target", "locale": "zh-CN"])
        let replacement = RoleplaySession.Turn(id: latest.id, text: latest.text, answer: "Different", rerollId: operation.id)
        let success = room(turns: [older, replacement, aside], available: false)
        XCTAssertTrue(operation.wasApplied(in: success, replacing: original))
        XCTAssertNil(success.rerollTarget)
        XCTAssertEqual(replacement.replyID, operation.id)
        XCTAssertNotEqual(latest.replyID, replacement.replyID)
        XCTAssertFalse(operation.wasApplied(in: room(id: "other", turns: [older, replacement]), replacing: original))
        let unchanged = RoleplaySession.Turn(id: latest.id, text: latest.text, answer: latest.answer, rerollId: operation.id)
        XCTAssertFalse(operation.wasApplied(in: room(turns: [older, unchanged]), replacing: original))
        let unacknowledged = RoleplaySession.Turn(id: latest.id, text: latest.text, answer: "Different")
        XCTAssertFalse(operation.wasApplied(in: room(turns: [older, unacknowledged]), replacing: original))
    }

    @MainActor
    func testExactExplorationRestoreDoesNotOpenAnotherChat() async {
        let cases: [(String?, String?)] = [("original", "session_unavailable"), ("original", nil), (nil, nil)]
        for (id, code) in cases {
            var requests: [String?] = []
            do {
                _ = try await ExplorationRestore.load(session: id, savingPosition: false,
                    pendingQuestion: false, strictSession: true) { requested in
                    requests.append(requested)
                    throw AccountError.response(status: 404, code: code, message: "unavailable")
                }
                XCTFail("Missing conversations cannot fall back to another room")
            } catch {
                XCTAssertEqual(requests, id == nil ? [] : [id])
            }
        }
        XCTAssertNoThrow(try ExplorationRestore.validate(session: "original", expected: "original"))
        XCTAssertThrowsError(try ExplorationRestore.validate(session: "unrelated", expected: "original"))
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

    func testLightweightPredictionsDecodeWithOrWithoutOldFields() throws {
        let episode = try JSONDecoder().decode(RoleplayEpisode.self, from: Data(#"""
            {"episode":1,"status":"aired","watched":true,
             "editorial":{"predictions":[{"title":"留下"},{"title":"离开","support":"旧版"}]}}
            """#.utf8))
        XCTAssertEqual(episode.editorial?.predictions?.map(\.title), ["留下", "离开"])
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

    func testPublicArtworkRejectsWrongHostsAndOnlyRetriesUnsignedVariantsOnce() throws {
        let path = "/i/" + String(repeating: "a", count: 64)
        let original = "https://img.codeiy.com" + path
        let thumb = try XCTUnwrap(LibraryAPI.image(original + "?format=webp&w=800"))
        let fallback = try XCTUnwrap(LibraryAPI.originalImage(for: thumb))
        XCTAssertEqual(fallback.absoluteString, original)
        XCTAssertNil(LibraryAPI.originalImage(for: fallback))
        let signed = try XCTUnwrap(LibraryAPI.image(original + "?w=800&sign=fixture"))
        XCTAssertNil(LibraryAPI.originalImage(for: signed))
        for origin in ["https://img.folio.example", "https://img.codeiy.com.invalid", "http://img.codeiy.com"] {
            XCTAssertNil(LibraryAPI.image(origin + path))
        }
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

    func testAgentUsesExactLatestEpisodeOrFallsBackToFeaturedWorkAndDirectory() throws {
        let catalog = try catalog()
        let release = try latestRelease()
        let entry = HomeAgentEntry(recommendation: release.items.first, catalog: catalog)
        XCTAssertEqual(entry.page, .episodeRoleplay("classic", "chapter-12", "旧城纪事", expectedRevision: 41))
        XCTAssertEqual(entry.episodeCompanion,
            .exploration(.init(work: "classic", title: "旧城纪事", edition: "", chapter: "chapter-12", recommendedEpisode: 12)))
        XCTAssertNil(HomeAgentEntry(recommendation: nil, catalog: catalog).episodeCompanion)
        XCTAssertEqual(HomeAgentEntry(recommendation: nil, catalog: catalog).page,
            .exploration(.init(work: "lead", title: "信号灯", edition: "2026 TV")))
        XCTAssertNil(HomeAgentEntry(recommendation: nil, catalog: nil).page)
    }

    func testLatestReleasePreservesOrderAndKeepsOnePlayableEpisodePerWork() throws {
        let release = try latestRelease()
        XCTAssertEqual(release.items.map(\.id), ["classic/chapter-12", "recent/episode-4"])
        XCTAssertEqual(release.items.dropFirst().first?.page,
            .episodeRoleplay("recent", "episode-4", "夜航", expectedRevision: 8))
        XCTAssertNil(release.items.first?.artwork(in: nil))
        XCTAssertEqual(release.items.last?.artwork(in: nil),
            "https://img.codeiy.com/i/12345678-abcd-1234-abcd-123456789012")
    }

    func testLatestSnapshotExpiresWithoutExtendingOnFailures() throws {
        let now = ContinuousClock().now
        let snapshot = LatestEpisodeSnapshot(release: try latestRelease(), fetchedAt: now)
        XCTAssertTrue(snapshot.isFresh(at: now.advanced(by: .seconds(59))))
        XCTAssertFalse(snapshot.isFresh(at: now.advanced(by: .seconds(60))))
    }

    func testLatestRecommendationRequiresCurrentAiredRevision() throws {
        func episode(_ json: String) throws -> RoleplayEpisode {
            try JSONDecoder().decode(RoleplayEpisode.self, from: Data(json.utf8))
        }
        let opened = try episode(#"{"episode":12,"status":"aired","revision":41}"#)
        let corrected = try episode(#"{"episode":12,"status":"aired","revision":42}"#)
        let scheduled = try episode(#"{"episode":12,"status":"scheduled","revision":41}"#)
        let unwatched = try episode(#"{"episode":12,"status":"aired","watched":false}"#)
        XCTAssertTrue(opened.matchesLatestRecommendation(revision: 41))
        XCTAssertFalse(corrected.matchesLatestRecommendation(revision: 41))
        XCTAssertFalse(scheduled.matchesLatestRecommendation(revision: 41))
        XCTAssertFalse(unwatched.matchesLatestRecommendation(revision: 41))
        XCTAssertTrue(unwatched.matchesLatestRecommendation(revision: 41, requireRevision: false))
    }

    func testRoleplayPublicAndAccountRevisionFence() throws {
        func episode(_ json: String) throws -> RoleplayEpisode {
            try JSONDecoder().decode(RoleplayEpisode.self, from: Data(json.utf8))
        }
        let status = try episode(#"{"episode":12,"status":"aired","revision":41}"#)
        XCTAssertNoThrow(try status.validateAccountEpisode(episode(#"{"episode":12,"status":"aired","watched":false}"#)))
        XCTAssertThrowsError(try status.validateAccountEpisode(episode(#"{"episode":12,"status":"aired","watched":true}"#)))
        XCTAssertThrowsError(try status.validateAccountEpisode(episode(#"{"episode":12,"status":"aired","watched":true,"revision":42}"#)))
        XCTAssertThrowsError(try status.validateAccountEpisode(episode(#"{"episode":1,"status":"aired","watched":true,"revision":41}"#)))
        XCTAssertThrowsError(try status.validateAccountEpisode(episode(#"{"episode":12,"status":"scheduled"}"#)))
    }

    func testWatchAuthorizationNamesAnExactPublication() throws {
        func status(_ payload: String) throws -> RoleplayEpisode {
            try JSONDecoder().decode(RoleplayEpisode.self, from: Data(payload.utf8))
        }
        let aired = try status(#"{"episode":2,"status":"aired","revision":19}"#)
        let scope = try XCTUnwrap(EpisodeWatchScope(work: "watch", chapter: "second-signal", status: aired))
        XCTAssertEqual(scope.confirmTitle, "看完了，聊第 2 集")
        XCTAssertNoThrow(try scope.validate(aired))
        XCTAssertNotEqual(scope, EpisodeWatchScope(work: "watch", chapter: "another-signal", status: aired))
        XCTAssertNotEqual(scope, EpisodeWatchScope(work: "another-work", chapter: "second-signal", status: aired))
        XCTAssertThrowsError(try scope.validate(status(#"{"episode":1,"status":"aired","revision":19}"#)))
        XCTAssertThrowsError(try scope.validate(status(#"{"episode":2,"status":"aired","revision":20}"#)))
        XCTAssertNil(EpisodeWatchScope(work: "watch", chapter: "second-signal",
            status: try status(#"{"episode":2,"status":"scheduled","revision":19}"#)))
        XCTAssertNil(RoleplayLaunch(work: "watch", chapter: "first", title: "信号", episode: 1).priorPage)
        XCTAssertEqual(RoleplayLaunch(work: "watch", chapter: "second-signal", title: "信号", episode: 2).priorPage,
            .exploration(.init(work: "watch", title: "信号", edition: "", chapter: "second-signal",
                recommendedEpisode: 2, earlierOnly: true)))
    }

    func testRoleplayInviteRequiresCanonicalTargetAndOneExactScene() throws {
        let prefix = "https://www.codeiy.com/work/watch/chapter/episode-12"
        let query = "?roleplay=1&latestRevision=41&roleScene=signal-deck&roleCharacter=keeper"
        let fragment = "#episode-roleplay"
        let url = try XCTUnwrap(URL(string: prefix + query + fragment))
        let invite = try XCTUnwrap(RoleplayInvite(url: url))
        XCTAssertEqual(invite.url, url)
        let bad = [
            prefix + fragment, prefix + query, prefix + query + "&roleCharacter=sailor" + fragment,
            prefix + query.replacingOccurrences(of: "41", with: "9007199254740992") + fragment,
            prefix + query.replacingOccurrences(of: "signal-deck", with: "signal%2Fdeck") + fragment,
            prefix.replacingOccurrences(of: "www.codeiy.com", with: "www.codeiy.com.example") + query + fragment,
            prefix.replacingOccurrences(of: "/watch/", with: "/%77atch/") + query + fragment,
        ]
        for value in bad {
            XCTAssertNil(RoleplayInvite(url: try XCTUnwrap(URL(string: value))), value)
        }
        let scene = RoleplayEpisode.Scene(id: "signal-deck", characterName: "灯塔领航员", label: "值夜",
            prompt: "", readerIdentity: nil, character: "keeper")
        let sameName = RoleplayEpisode.Scene(id: "signal-deck", characterName: "灯塔领航员", label: "值夜",
            prompt: "", readerIdentity: nil, character: "sailor")
        func episode(watched: Bool = true, revision: Int64 = 41, scenes: [RoleplayEpisode.Scene]) -> RoleplayEpisode {
            .init(episode: 12, status: "aired", watched: watched, revision: revision, entries: scenes,
                sessions: nil, editorial: nil)
        }
        let selection = RoleplaySelection.invitation(invite)
        XCTAssertEqual(selection.scenes(in: episode(scenes: [sameName, scene])).map(\.character), ["keeper"])
        XCTAssertTrue(selection.scenes(in: episode(watched: false, scenes: [scene])).isEmpty)
        XCTAssertTrue(selection.scenes(in: episode(revision: 42, scenes: [scene])).isEmpty)
        XCTAssertTrue(selection.scenes(in: episode(scenes: [sameName])).isEmpty)
        XCTAssertTrue(selection.scenes(in: episode(scenes: [scene, scene])).isEmpty)
    }

    private func latestRelease() throws -> LatestEpisodeRelease {
        let data = Data(#"""
            {"items":[
              {"work":"recent","chapter":"episode-5","workName":"夜航","episode":5,"status":"scheduled","revision":9},
              {"work":"classic","chapter":"chapter-12","workName":"旧城纪事","episode":12,"status":"aired","revision":41,
               "href":"/work/classic/chapter/chapter-12","airedAt":"2026-12-05T08:00:00Z","availableAt":"2026-12-12T08:00:00Z",
               "image":"https://private-r2.example/preview"},
              {"work":"recent","chapter":"episode-4","workName":"夜航","episode":4,"status":"aired","revision":8,
               "image":"https://img.codeiy.com/i/12345678-abcd-1234-abcd-123456789012"},
              {"work":"classic","chapter":"chapter-11","workName":"旧城纪事","episode":11,"status":"aired","revision":70},
              {"work":"unsafe","chapter":"../draft","workName":"草稿","episode":3,"status":"aired","revision":5}
            ]}
            """#.utf8)
        return try JSONDecoder().decode(LatestEpisodeRelease.self, from: data)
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

final class ConversationTests: XCTestCase {
    func testAutomaticScrollHasSeparateLeaveAndReturnThresholds() {
        var following = true
        for (gap, expected) in [(0, true), (80, true), (81, false), (79, false), (29, false),
                                (28, true), (30, true), (-12, true)] {
            following = ConversationScroll.follows(gap: CGFloat(gap), wasFollowing: following)
            XCTAssertEqual(following, expected)
        }
    }

    func testOnlyGuestQuotaResponsesOfferSignIn() {
        let exhausted = TrialNotice(.response(status: 401, code: "guest_trial_exhausted", message: "试聊已用完"))
        XCTAssertEqual(exhausted?.requiresLogin, true)
        XCTAssertEqual(exhausted?.message, "试聊已用完")
        XCTAssertEqual(TrialNotice(.response(status: 503, code: "guest_trial_unavailable", message: ""))?.requiresLogin, false)
        XCTAssertNil(TrialNotice(.response(status: 401, code: nil, message: "已过期")))
        XCTAssertNil(TrialNotice(.response(status: 429, code: nil, message: "今日已用完")))
    }

    func testOldRepliesAndTitlesUseReadableText() throws {
        let data = Data(#"""
        {"id":"t","question":"他怕什么？","chapter":"locusts","scene":"","status":"completed",
        "answer":"壬氏担心的是歉收。〔c1〕 [[FOLLOWUPS]]\n这里不能直接显示",
        "followUps":["为什么怕歉收？","为什么怕歉收？","他怕什么？","[[FOLLOWUPS]]"],
        "cards":[
          {"id":"a","kind":"evidence","title":"locusts","text":"一","href":"/work/mao/chapter/locusts#one","source":"mao@1"},
          {"id":"b","kind":"evidence","title":"locusts","text":"一","href":"/work/mao/chapter/locusts#one","source":"mao@1"},
          {"id":"c","kind":"evidence","title":"locusts","text":"二","href":"/work/mao/chapter/locusts#two","source":"mao@1"}
        ]}
        """#.utf8)
        let turn = try JSONDecoder().decode(ExplorationTurn.self, from: data)
        XCTAssertEqual(turn.answer, "壬氏担心的是歉收。")
        XCTAssertEqual(turn.followUps, ["为什么怕歉收？"])
        XCTAssertEqual(turn.cards.count, 2)
        let chapter = Entry(slug: "locusts", title: "蝗 · 全剧第 49 话", subtitle: "", href: "/work/mao/chapter/locusts", intro: nil, image: nil, companionTopics: nil)
        let work = Work(slug: "mao", title: "药屋", edition: "", intro: "", href: "/work/mao", image: nil, companionTopics: nil, characters: nil, chapters: [chapter])
        XCTAssertEqual(turn.cards[0].displayTitle(in: work), chapter.title)
        XCTAssertEqual(turn.cards[0].displayTitle(in: nil), "回看这一段")
        XCTAssertEqual(turn.cards[1].destination(in: "mao", session: "s"), .chapter("mao", "locusts", "two", "s"))
        XCTAssertEqual(ConversationCopy.prose("一个细节[[FOLL"), "一个细节")
        XCTAssertEqual(ConversationCopy.prose("书里写着[猫]"), "书里写着[猫]")
    }

    @MainActor
    func testResumeDropsStaleSessionOnlyOnce() async throws {
        for code in ["session_unavailable", nil] {
            var requests: [String?] = []
            let result = try await ExplorationRestore.load(session: "old", savingPosition: false, pendingQuestion: false) { session in
                requests.append(session)
                if session != nil { throw AccountError.response(status: 404, code: code, message: "old") }
                return Data("new-reader".utf8)
            }
            XCTAssertEqual(requests, ["old", nil])
            XCTAssertEqual(result, Data("new-reader".utf8))
        }
    }

    @MainActor
    func testRestoreDoesNotResubmitOrChangeScope() async {
        for (code, position, pending) in [("scope_unavailable", true, false), ("work_unavailable", false, false),
                                          ("session_unavailable", false, true), (nil, true, false)] {
            var calls = 0
            do {
                _ = try await ExplorationRestore.load(session: "s", savingPosition: position, pendingQuestion: pending) { _ in
                    calls += 1
                    throw AccountError.response(status: 404, code: code, message: "not available")
                }
                XCTFail("Missing content must stay unavailable")
            } catch { XCTAssertEqual(calls, 1) }
        }
    }
}

final class ChatCompanionTests: XCTestCase {
    func testMatchOnlyUnambiguousCastAliasesAndBoundLookups() throws {
        func entry(_ slug: String, _ name: String) -> Entry {
            Entry(slug: slug, title: name, subtitle: "", href: "", intro: nil, image: nil, companionTopics: nil)
        }
        let keeper = entry("keeper", "灯塔领航员")
        let alias = "cast-012ff5686818"
        XCTAssertEqual(ChatCast.identities([keeper])[alias], "keeper")
        XCTAssertNil(ChatCast.identities([keeper, entry("twin", keeper.title)])[alias])
        XCTAssertEqual(ChatCast.identities([keeper, entry(alias, "别人")])[alias], alias)
        XCTAssertNil(ChatCast.identities([keeper, keeper])["keeper"])
        let episodes = (1...50).map { entry("ep-\($0)", "") }
        let cast = ChatCast(work: "demo", title: "灯塔", chapters: episodes + [episodes[49]],
                            people: [keeper], showing: [keeper])
        XCTAssertEqual(cast.chapters.count, 12)
        XCTAssertEqual(cast.chapters.first?.slug, "ep-50")
        XCTAssertEqual(cast.chapters.last?.slug, "ep-39")
    }

    func testStartersExcludeSpeakerAndKeepEditedDraft() {
        var scene = RoleplayEpisode.Scene(id: "pier", characterName: "领航员", label: "码头", prompt: "等我！",
            readerIdentity: nil, character: "keeper", readerStarters: ["  ", "你来了！", "一起走？", "一起走。", "好", "慢点", "再见"])
        let options = scene.replies(opening: "你来了。")
        XCTAssertEqual(options, ["一起走？", "好", "慢点"])
        XCTAssertTrue(ChatSuggestions.canReplace(" / ", options: options))
        XCTAssertTrue(ChatSuggestions.canReplace(" 好 ", options: options))
        XCTAssertFalse(ChatSuggestions.canReplace("好，我等你", options: options))
        scene.readerStarters = [" "]
        XCTAssertEqual(scene.replies(opening: nil), ["等我！"])
    }

    func testNextSuggestionBelongsToCurrentReply() throws {
        let room = try JSONDecoder().decode(RoleplaySession.self, from: Data("""
            {"id":"room","revisionChanged":false,"state":{"mode":"acting","turns":[
              {"id":"first","mode":"acting","text":"嗯","answer":"好","rerollId":"changed"}
            ]}}
            """.utf8))
        let turn = try XCTUnwrap(room.suggestionTurn)
        XCTAssertNil(NextReplies(turnId: turn.id, rerollId: nil, suggestions: ["旧"]).options(for: turn))
        XCTAssertNil(NextReplies(turnId: "old", rerollId: "changed", suggestions: ["旧"]).options(for: turn))
        XCTAssertEqual(NextReplies(turnId: turn.id, rerollId: "changed", suggestions: [" ", " 好 ", "走", "嗯"])
            .options(for: turn), ["好", "走"])
        let quiet = RoleplaySession.Turn(id: "second", text: "嗯", answer: "……", mode: "acting")
        let next = RoleplaySession(id: room.id, state: .init(mode: "acting", turns: [turn, quiet]),
            entry: nil, opening: nil, evidence: nil, predictions: nil, revisionChanged: false)
        XCTAssertNil(next.suggestionTurn)
    }
}

final class CompanionMotionTests: XCTestCase {
    typealias Turn = RoleplaySession.Turn

    func testOnlyMatchingLatestAnswerCanReact() {
        let first = Turn(id: "a", text: "你好", answer: "你好")
        let replacement = Turn(id: "b", text: "好久不见", answer: "你还记得我？", mood: "flustered", rerollId: "c")
        let turns = [first, replacement, Turn(id: "d", text: "嗯", answer: nil)]
        XCTAssertNil(CompanionReaction(turns: turns, request: "a"))
        XCTAssertNil(CompanionReaction(turns: turns, request: "b"))
        XCTAssertNil(CompanionReaction(turns: turns, request: "c", replacing: "a"))
        XCTAssertEqual(CompanionReaction(turns: turns, request: "c", replacing: "b")?.intent, "bashful_react")
    }

    func testResponseAndRecentContextDetermineMovement() {
        func react(_ text: String, _ answer: String, _ mood: String = "warm", prior: [Turn] = []) -> String? {
            let turn = Turn(id: "new", text: text, answer: answer, mood: mood)
            return CompanionReaction(turns: prior + [turn], request: "new")?.intent
        }
        XCTAssertEqual(react("来打个滚", "看好了"), "playful_tumble")
        XCTAssertEqual(react("如果我想看打滚", "看好了"), "idle_rest")
        XCTAssertEqual(react("来打个滚", "才不，就这一次也不行"), "idle_rest")
        XCTAssertEqual(react("别打滚", "好吧", "flustered"), "quiet_companion")
        XCTAssertEqual(react("我脸红了", "……", "flustered"), "quiet_companion")
        XCTAssertEqual(react("我脸红了", "嗯"), "idle_rest")
        XCTAssertEqual(react("这个呢", "让我看看"), "curious_step")
        XCTAssertEqual(react("这个呢", "让我看看，我陪着你"), "idle_rest")
        let sad = Turn(id: "a", text: "被嘲笑了", answer: "嗯")
        XCTAssertEqual(react("这个呢", "让我看看", prior: [sad]), "quiet_companion")
    }

    func testPublishedManifestAndApprovedAssetOrigins() throws {
        let digest = String(repeating: "a", count: 64)
        let prefix = "/published/v1/companions/"
        let raw = """
        {"schemaVersion":1,"enabled":true,"packs":{"bad":{},"work/person":{
            "workId":"work","characterId":"person","assetVersion":"v1","packSha256":"\(digest)",
            "packUrl":"\(prefix)pack.json","atlasUrl":"\(prefix)atlas.png","fallbackUrl":"\(prefix)fallback.png",
            "atlasSha256":"\(digest)","fallbackSha256":"\(digest)"}}}
        """
        func manifest(_ value: String) throws -> CompanionManifest {
            try JSONDecoder().decode(CompanionManifest.self, from: Data(value.utf8))
        }
        XCTAssertNotNil(try manifest(raw).entry(for: "work/person"))
        XCTAssertNil(try manifest(raw).entry(for: "other/person"))
        XCTAssertNil(try manifest(raw.replacingOccurrences(of: "true", with: "false")).entry(for: "work/person"))
        XCTAssertNil(try manifest(raw.replacingOccurrences(of: "work/person", with: "other/person")).entry(for: "other/person"))
        XCTAssertNotNil(CompanionStore.url(prefix + "manifest.json"))
        XCTAssertNotNil(CompanionStore.url("/i/" + digest))
        for bad in ["https://outside.example" + prefix + "a.png", prefix + "../a", prefix + "%2e%2e/a",
                    prefix + "a?x=y", "file:///a", "https://media.codeiy.com/i/" + digest] {
            XCTAssertNil(CompanionStore.url(bad))
        }
    }
}
