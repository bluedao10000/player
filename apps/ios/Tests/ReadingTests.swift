import XCTest

final class ReadingTests: XCTestCase {
    @MainActor
    func testFourTabNavigationOffline() {
        let app = XCUIApplication()
        app.launchEnvironment["FOLIO_SITE_URL"] = ProcessInfo.processInfo.environment["FOLIO_SITE_URL"]
            ?? "http://127.0.0.1:9"
        app.launch()

        let tabs = app.tabBars.firstMatch
        XCTAssertTrue(tabs.waitForExistence(timeout: 8))
        XCTAssertEqual(tabs.buttons.allElementsBoundByIndex.map(\.label), ["发现", "书库", "对话", "我的"])
        tabs.buttons["书库"].tap()
        let works = app.buttons["library-section-works"]
        XCTAssertTrue(works.waitForExistence(timeout: 8))
        XCTAssertTrue(works.isSelected)
        let episodes = app.buttons["library-section-episodes"]
        episodes.tap()
        XCTAssertTrue(episodes.isSelected)
        tabs.buttons["对话"].tap()
        let all = app.buttons["activity-filter-all"]
        XCTAssertTrue(all.waitForExistence(timeout: 8))
        XCTAssertTrue(all.isSelected)
        let roleplay = app.buttons["activity-filter-roleplay"]
        roleplay.tap()
        XCTAssertTrue(roleplay.isSelected)
        tabs.buttons["书库"].tap()
        XCTAssertTrue(episodes.isSelected)
        tabs.buttons["对话"].tap()
        XCTAssertTrue(roleplay.isSelected)
    }

    @MainActor
    func testUnifiedCatalogSearch() throws {
        let env = ProcessInfo.processInfo.environment
        guard env["FOLIO_ACTIVITY_TEST"] == "1", let site = env["FOLIO_SITE_URL"],
              let server = URL(string: site), server.scheme == "http", server.host == "127.0.0.1" else {
            throw XCTSkip("Run against Fixtures/activity_server.py on 127.0.0.1")
        }
        let app = XCUIApplication()
        app.launchEnvironment["FOLIO_SITE_URL"] = site
        app.launch()

        app.tabBars.buttons["书库"].tap()
        let search = app.textFields["catalog-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 8))
        search.tap()
        search.typeText("Beacon\n")
        XCTAssertTrue(app.buttons["world-lighthouse-signal"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.buttons["entry-keeper"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.buttons["entry-empty-beacon"].waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["world-night-map"].exists)
        XCTAssertFalse(app.buttons["catalog-search-all"].exists)
        app.descendants(matching: .any)["directory-work-filter"].firstMatch.tap()
        let night = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "夜航地图 · ")).firstMatch
        XCTAssertTrue(night.waitForExistence(timeout: 5))
        night.tap()
        let broaden = app.buttons["catalog-search-all"]
        XCTAssertTrue(broaden.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["entry-keeper"].exists)
        capture("筛选无结果时保留关键词", app)
        broaden.tap()
        XCTAssertEqual(search.value as? String, "Beacon")
        XCTAssertTrue(app.buttons["entry-keeper"].waitForExistence(timeout: 5))
        XCTAssertFalse(broaden.exists)
        app.buttons["清除搜索"].tap()
        XCTAssertTrue(app.buttons["library-section-works"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.buttons["library-section-works"].isSelected)
    }

    @MainActor
    func testActivityJourney() async throws {
        let env = ProcessInfo.processInfo.environment
        guard env["FOLIO_ACTIVITY_TEST"] == "1", let site = env["FOLIO_SITE_URL"],
              let server = URL(string: site), server.scheme == "http", server.host == "127.0.0.1" else {
            throw XCTSkip("Run against Fixtures/activity_server.py on 127.0.0.1")
        }
        let app = XCUIApplication()
        app.launchEnvironment["FOLIO_SITE_URL"] = site
        app.launch()

        let tabs = app.tabBars.firstMatch
        let homeRows = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "discover-conversation-"))
        XCTAssertTrue(app.buttons["agent-hero"].waitForExistence(timeout: 12))
        XCTAssertEqual(homeRows.count, 0)
        tabs.buttons["对话"].tap()
        let discover = app.buttons["activity-discover"]
        XCTAssertTrue(discover.waitForExistence(timeout: 8))
        discover.tap()
        XCTAssertTrue(tabs.buttons["发现"].isSelected)

        app.buttons["home-profile"].tap()
        try await signIn(app, email: "ios-hub@example.invalid", mailpit: site)
        XCTAssertTrue(app.buttons["退出登录"].waitForExistence(timeout: 12))
        tabs.buttons["发现"].tap()
        let allHistory = app.buttons["discover-all-conversations"]
        XCTAssertTrue(allHistory.waitForExistence(timeout: 12))
        XCTAssertEqual(homeRows.count, 2)
        XCTAssertTrue(homeRows.element(boundBy: 0).label.contains("灯塔领航员"))
        XCTAssertTrue(homeRows.element(boundBy: 1).label.contains("夜航地图"))
        XCTAssertFalse(app.staticTexts["值夜灯在清晨亮起。"].exists)
        XCTAssertFalse(app.staticTexts["陪聊只回到原来的夜航地图。"].exists)
        capture("发现 · 接着聊", app)

        homeRows.element(boundBy: 0).tap()
        XCTAssertTrue(app.staticTexts["roleplay-episode-heading"].waitForExistence(timeout: 12))
        let roleAnswer = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "我一直守在这座塔上。")).firstMatch
        XCTAssertTrue(roleAnswer.waitForExistence(timeout: 12))
        XCTAssertFalse(tabs.exists && tabs.isHittable)
        let roleDraft = app.descendants(matching: .any)["roleplay-question"].firstMatch
        XCTAssertTrue(roleDraft.waitForExistence(timeout: 8))
        let draftMarker = "Beacon " + UUID().uuidString.lowercased().prefix(5)
        roleDraft.tap()
        roleDraft.typeText(draftMarker)
        let savedDraft = try XCTUnwrap(roleDraft.value as? String)
        XCTAssertTrue(savedDraft.contains(draftMarker))
        app.navigationBars.firstMatch.buttons.firstMatch.tap()
        XCTAssertTrue(allHistory.waitForExistence(timeout: 8))

        app.terminate()
        app.launch()
        XCTAssertTrue(tabs.waitForExistence(timeout: 8))
        tabs.buttons["我的"].tap()
        XCTAssertTrue(app.buttons["退出登录"].waitForExistence(timeout: 12))
        tabs.buttons["发现"].tap()
        XCTAssertTrue(allHistory.waitForExistence(timeout: 12))
        allHistory.tap()
        XCTAssertTrue(tabs.buttons["对话"].isSelected)
        let history = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "activity-conversation-"))
        let originalRole = app.buttons[
            "activity-conversation-roleplay/lighthouse-signal/empty-beacon/17ef9383-5753-4e06-a79c-50cd72f39101"]
        let originalChat = app.buttons["activity-conversation-exploration/night-map/17ef9383-5753-4e06-a79c-50cd72f39102"]
        XCTAssertTrue(originalRole.waitForExistence(timeout: 12))
        XCTAssertTrue(originalChat.waitForExistence(timeout: 8))
        XCTAssertTrue(app.buttons["activity-filter-all"].isSelected)
        XCTAssertEqual(history.count, 2)
        let guesses = app.buttons["activity-guesses"]
        XCTAssertTrue(guesses.label.contains("1 条可揭晓"))
        XCTAssertFalse(guesses.label.contains("共"))
        XCTAssertEqual(guesses.value as? String, "已折叠")
        capture("对话 · 全部", app)

        originalRole.tap()
        XCTAssertTrue(roleAnswer.waitForExistence(timeout: 12))
        XCTAssertTrue(roleDraft.waitForExistence(timeout: 8))
        XCTAssertEqual(roleDraft.value as? String, savedDraft)
        XCTAssertFalse(app.staticTexts["你，" + savedDraft].exists)
        app.navigationBars.firstMatch.buttons.firstMatch.tap()

        let companion = app.buttons["activity-filter-exploration"]
        XCTAssertTrue(companion.waitForExistence(timeout: 8))
        companion.tap()
        XCTAssertEqual(history.count, 1)
        history.firstMatch.tap()
        let answer = app.descendants(matching: .any)["exploration-latest-answer"].firstMatch
        XCTAssertTrue(answer.waitForExistence(timeout: 12))
        XCTAssertTrue(app.staticTexts["你，先读哪一张地图？"].waitForExistence(timeout: 8))
        XCTAssertFalse(tabs.exists && tabs.isHittable)
        app.navigationBars.firstMatch.buttons.firstMatch.tap()

        let roleplay = app.buttons["activity-filter-roleplay"]
        XCTAssertTrue(roleplay.waitForExistence(timeout: 8))
        roleplay.tap()
        let more = app.buttons["activity-load-more"]
        reveal(more, app)
        more.tap()
        let retry = app.buttons["activity-retry"]
        reveal(retry, app)
        retry.tap()
        let older = app.buttons[
            "activity-conversation-roleplay/lighthouse-signal/empty-beacon/17ef9383-5753-4e06-a79c-50cd72f39103"]
        XCTAssertTrue(older.waitForExistence(timeout: 12))
        XCTAssertEqual(history.count, 2)

        reveal(guesses, app)
        XCTAssertTrue(guesses.label.contains("共 1 条 · 1 条可揭晓"))
        guesses.tap()
        let guess = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "activity-guess-")).firstMatch
        XCTAssertTrue(guess.waitForExistence(timeout: 8))
        XCTAssertTrue(guess.label.contains("可揭晓"))
        XCTAssertFalse(guess.label.contains("值夜灯在清晨亮起"))
        capture("对话 · 我的猜想", app)
        guess.tap()
        let confirm = app.buttons["activity-guess-confirm"]
        let result = app.staticTexts["值夜灯在清晨亮起。"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 12))
        XCTAssertFalse(result.exists)
        confirm.tap()
        XCTAssertTrue(result.waitForExistence(timeout: 12))
        XCTAssertTrue(tabs.waitForExistence(timeout: 8))
        capture("确认看完后揭晓", app)
        app.navigationBars["我的猜想"].buttons.firstMatch.tap()
        let reviewed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label CONTAINS %@", "可回顾"),
            object: guess)
        XCTAssertEqual(XCTWaiter.wait(for: [reviewed], timeout: 12), .completed)
        guesses.tap()
        XCTAssertEqual(guesses.value as? String, "已折叠")
        XCTAssertFalse(guesses.label.contains("可揭晓"))
        tabs.buttons["书库"].tap()
        tabs.buttons["对话"].tap()
        XCTAssertEqual(guesses.value as? String, "已折叠")
        capture("我的猜想 · 已回顾收起", app)
        guesses.tap()
        guess.tap()
        XCTAssertTrue(result.waitForExistence(timeout: 12))
        XCTAssertFalse(confirm.exists)
        let confirmations = try await fixtureWatchCount(server)
        XCTAssertEqual(confirmations, 1)

        tabs.buttons["我的"].tap()
        let logout = app.buttons["退出登录"]
        reveal(logout, app)
        logout.tap()
        app.buttons["确认退出"].tap()
        XCTAssertTrue(app.buttons["邮箱验证码登录"].waitForExistence(timeout: 12))
        tabs.buttons["对话"].tap()
        XCTAssertTrue(discover.waitForExistence(timeout: 8))
        XCTAssertFalse(result.exists)
        XCTAssertFalse(guesses.exists)
        XCTAssertEqual(history.count, 0)
        tabs.buttons["发现"].tap()
        XCTAssertFalse(allHistory.exists)
    }

    @MainActor
    func testChatFromDiscoveryProtectsDraftAndRequestsNextLineOnDemand() async throws {
        let site = try roleplayEntryFixture("entry-chat")
        try await resetRoleplayEntryFixture(site)
        let app = XCUIApplication()
        app.launchEnvironment["FOLIO_SITE_URL"] = site.absoluteString
        app.launch()
        try await resetFixtureReader(app, site: site, signInAfterLogout: false)
        app.tabBars.buttons["发现"].tap()
        let cast = app.buttons["chat-cast-lighthouse-signal-keeper"]
        XCTAssertTrue(cast.waitForExistence(timeout: 10))
        XCTAssertTrue(cast.label.contains("第 2 集"))
        capture("发现 · 找角色聊聊", app)
        cast.tap()
        let watch = app.buttons["roleplay-confirm"]
        XCTAssertTrue(watch.waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["chat-suggestion-你一直在等我吗？"].exists)
        watch.tap()
        let draft = app.descendants(matching: .any)["roleplay-question"].firstMatch
        XCTAssertTrue(draft.waitForExistence(timeout: 12))
        let first = app.buttons["chat-suggestion-你一直在等我吗？"]
        let second = app.buttons["chat-suggestion-今晚换我守灯吧。"]
        XCTAssertTrue(first.waitForExistence(timeout: 8))
        let actor = app.buttons["companion-actor"]
        let restore = app.buttons["companion-show"]
        if restore.exists { restore.tap() }
        guard actor.waitForExistence(timeout: 8) else { return XCTFail("未显示角色小人") }
        let center = draft.frame.midX
        let entered = NSPredicate { _, _ in actor.frame.midX >= center - 30 }
        let walk = XCTNSPredicateExpectation(predicate: entered, object: nil)
        await fulfillment(of: [walk], timeout: 6)
        XCTAssertFalse(app.buttons["chat-suggestion-海上安静下来。"].exists)
        capture("角色开场 · 两句可编辑建议", app)
        let point = actor.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let original = actor.frame.midX
        point.press(forDuration: 0.1, thenDragTo: point.withOffset(CGVector(dx: 82, dy: 0)))
        XCTAssertGreaterThan(actor.frame.midX, original + 45)
        app.buttons["companion-hide"].tap()
        XCTAssertTrue(restore.waitForExistence(timeout: 3))
        XCTAssertFalse(actor.exists)
        restore.tap()
        XCTAssertTrue(actor.waitForExistence(timeout: 6))
        first.tap()
        XCTAssertEqual(draft.value as? String, "你一直在等我吗？")
        XCTAssertTrue(app.buttons["companion-compact"].waitForExistence(timeout: 3))
        capture("输入时收起小人", app)
        second.tap()
        XCTAssertEqual(draft.value as? String, "今晚换我守灯吧。")
        app.buttons["发送"].tap()
        let next = app.buttons["roleplay-next"]
        XCTAssertTrue(next.waitForExistence(timeout: 8))
        XCTAssertTrue(actor.waitForExistence(timeout: 3))
        actor.tap()
        let before = try await roleplayEntryState(site)
        XCTAssertEqual(before.events, ["confirm", "open:signal-deck", "speak"])
        next.tap()
        let reply = app.buttons["chat-suggestion-我陪你一起等。"]
        XCTAssertTrue(reply.waitForExistence(timeout: 10))
        capture("怎么接 · 按需提供建议", app)
        reply.tap()
        XCTAssertEqual(draft.value as? String, "我陪你一起等。")
        draft.typeText("!")
        app.buttons["chat-suggestion-那你先歇一会儿。"].tap()
        XCTAssertEqual(draft.value as? String, "我陪你一起等。!")
        XCTAssertTrue(app.staticTexts["已保留你的输入，清空后可换一句。"].exists)
        next.tap()
        next.tap()
        XCTAssertTrue(reply.waitForExistence(timeout: 5))
        let after = try await roleplayEntryState(site)
        XCTAssertEqual(after.events, before.events + ["suggestions"])
    }

    @MainActor
    func testFeaturedWorkAndCharacterTopics() throws {
        let site = try roleplayEntryFixture("entry-chat")
        let app = XCUIApplication()
        app.launchEnvironment["FOLIO_SITE_URL"] = site.absoluteString
        app.launch()
        let featured = app.buttons["discover-featured"]
        XCTAssertTrue(featured.waitForExistence(timeout: 10))
        featured.tap()
        let work = app.buttons["world-lighthouse-signal"].firstMatch
        XCTAssertTrue(work.waitForExistence(timeout: 5))
        work.tap()
        XCTAssertTrue(app.buttons["chat-cast-lighthouse-signal-keeper"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["exploration-entry"].exists)
        capture("作品 · 分集、角色与剧情陪聊", app)
        let first = app.buttons["entry-empty-beacon"]
        let latest = app.buttons["entry-morning-signal"]
        XCTAssertLessThan(latest.frame.minY, first.frame.minY)
        app.buttons["work-episode-order"].tap()
        XCTAssertLessThan(first.frame.minY, latest.frame.minY)
        let profile = app.buttons["entry-keeper"]
        reveal(profile, app)
        profile.tap()
        XCTAssertTrue(app.buttons["character-roleplay-entry"].waitForExistence(timeout: 10))
        app.buttons["exploration-entry"].tap()
        let topic = app.buttons["chat-suggestion-他在等谁的信号？"]
        XCTAssertTrue(topic.waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["companion-actor"].waitForExistence(timeout: 6))
        capture("人物专属话题", app)
        topic.tap()
        let draft = app.descendants(matching: .any)["exploration-question"].firstMatch
        XCTAssertEqual(draft.value as? String, "他在等谁的信号？")
    }

    @MainActor
    func testEditorialRoleplayOpeningPrompt() async throws {
        let env = ProcessInfo.processInfo.environment
        guard env["FOLIO_ACTIVITY_TEST"] == "1", let site = env["FOLIO_SITE_URL"],
              let server = URL(string: site), server.scheme == "http", server.host == "127.0.0.1" else {
            throw XCTSkip("Run against Fixtures/activity_server.py on 127.0.0.1")
        }
        let opening = server.appendingPathComponent("opening")
        let app = XCUIApplication()
        app.launchEnvironment["FOLIO_SITE_URL"] = opening.absoluteString
        app.launch()

        let tabs = app.tabBars.firstMatch
        try await resetFixtureReader(app, site: opening)
        tabs.buttons["发现"].tap()
        let watch = app.buttons["agent-roleplay-confirm"]
        reveal(watch, app)
        watch.tap()

        let composer = app.descendants(matching: .any)["roleplay-question"].firstMatch
        let suggestions = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "chat-suggestion-"))
        func choose(_ scene: String, changing: Bool = true) {
            if changing {
                let change = app.buttons["roleplay-change-scene"]
                XCTAssertTrue(change.waitForExistence(timeout: 5))
                XCTAssertTrue(change.isHittable)
                change.tap()
            }
            let button = app.buttons["roleplay-scene-" + scene]
            reveal(button, app)
            button.tap()
            XCTAssertTrue(composer.waitForExistence(timeout: 12))
        }
        func accepted(_ text: String) {
            XCTAssertTrue(app.staticTexts["你，" + text].waitForExistence(timeout: 8))
            let response = app.descendants(matching: .any).matching(
                NSPredicate(format: "label CONTAINS %@", "收到完整编辑台词。")).firstMatch
            XCTAssertTrue(response.waitForExistence(timeout: 8))
            XCTAssertEqual(suggestions.count, 0)
        }

        choose("price", changing: false)
        let priceLine = "价钱还没开，你怎么知道柜台后那人真想买？"
        let price = app.buttons["chat-suggestion-" + priceLine]
        XCTAssertTrue(price.waitForExistence(timeout: 8))
        XCTAssertEqual(suggestions.count, 1)
        XCTAssertEqual(price.label, priceLine)
        capture("长句开场建议 · 发出前", app)
        XCTAssertGreaterThanOrEqual(price.frame.height, 44)
        price.tap()
        XCTAssertEqual(composer.value as? String, priceLine)
        XCTAssertFalse(app.staticTexts["你，" + priceLine].exists)
        XCTAssertEqual(suggestions.count, 0)
        capture("轻点只填入，保留编辑机会", app)
        app.buttons["发送"].tap()
        accepted(priceLine)

        choose("exit")
        let exitLine = "你刚进门就留意出口，是在替你们俩找退路吗？"
        let exit = app.buttons["chat-suggestion-" + exitLine]
        XCTAssertTrue(exit.waitForExistence(timeout: 8))
        XCTAssertEqual(exit.label, exitLine)
        exit.tap()
        XCTAssertEqual(composer.value as? String, exitLine)
        composer.typeText("!")
        app.buttons["发送"].tap()
        accepted(exitLine + "!")

        choose("silent")
        XCTAssertEqual(suggestions.count, 0)
        let editLongLine = app.buttons["roleplay-edit-opening-suggestion"]
        XCTAssertFalse(editLongLine.exists)

        choose("oversize")
        XCTAssertEqual(suggestions.count, 0)
        XCTAssertTrue(editLongLine.waitForExistence(timeout: 8))
        editLongLine.tap()
        XCTAssertEqual(composer.value as? String, String(repeating: "字", count: 1501))
        XCTAssertFalse(app.buttons["发送"].isEnabled)

        app.navigationBars.firstMatch.buttons.firstMatch.tap()
        XCTAssertTrue(tabs.waitForExistence(timeout: 8))
        tabs.buttons["我的"].tap()
        let logout = app.buttons["退出登录"]
        reveal(logout, app)
        logout.tap()
        app.buttons["确认退出"].tap()
        XCTAssertTrue(app.buttons["邮箱验证码登录"].waitForExistence(timeout: 12))
    }

    @MainActor
    func testRoleplayRecommendationRecoversSameEpisode() async throws {
        let site = try roleplayEntryFixture("entry-recommendation")
        let app = XCUIApplication()
        app.launchEnvironment["FOLIO_SITE_URL"] = site.absoluteString
        app.launch()
        try await resetFixtureReader(app, site: site)
        app.tabBars.buttons["发现"].tap()
        let watch = app.buttons["agent-roleplay-confirm"]
        reveal(watch, app)
        watch.tap()
        let retry = app.buttons["roleplay-retry-episode"]
        XCTAssertTrue(retry.waitForExistence(timeout: 12))
        XCTAssertTrue(app.staticTexts["本集的角色场景没加载出来，请重试。"].exists)
        XCTAssertTrue(app.buttons["roleplay-view-work"].exists)
        XCTAssertTrue(app.buttons["roleplay-back-library"].exists)
        capture("本集场景加载失败，可重试", app)
        retry.tap()
        let confirm = app.buttons["roleplay-confirm"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 10))
        XCTAssertTrue(confirm.label.contains("第 2 集"))
        XCTAssertFalse(app.buttons["roleplay-scene-signal-deck"].exists)
        capture("更新后仍是第 2 集，先确认观看", app)
        confirm.tap()
        XCTAssertTrue(app.buttons["roleplay-scene-signal-deck"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["roleplay-scene-shore"].exists)
        capture("第 2 集仍可选场景", app)
        let recommendationState = try await roleplayEntryState(site)
        XCTAssertEqual(recommendationState.events, ["confirm"])
        XCTAssertEqual(recommendationState.statusCalls, 4)

        app.navigationBars.firstMatch.buttons.firstMatch.tap()
        app.tabBars.buttons["书库"].tap()
        let search = app.textFields["catalog-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 8))
        search.tap()
        search.typeText("Beacon\n")
        let person = app.buttons["entry-keeper"]
        reveal(person, app)
        person.tap()
        let folio = app.buttons["exploration-entry"]
        let role = app.buttons["character-roleplay-entry"]
        XCTAssertTrue(folio.waitForExistence(timeout: 10))
        XCTAssertTrue(folio.label.contains("和 Folio 聊聊灯塔领航员"))
        XCTAssertTrue(role.waitForExistence(timeout: 10))
        XCTAssertTrue(role.label.contains("和灯塔领航员说话"))
        capture("角色详情区分 Folio 和角色对话", app)
        role.tap()
        XCTAssertTrue(app.descendants(matching: .any)["roleplay-question"].firstMatch.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["roleplay-scene-shore"].exists)
    }

    @MainActor
    func testExactRoleplayInviteAndExpiredRecovery() async throws {
        let site = try roleplayEntryFixture("entry-invite")
        let app = XCUIApplication()
        app.launchEnvironment["FOLIO_SITE_URL"] = site.absoluteString
        app.launch()
        try await resetFixtureReader(app, site: site)
        app.terminate()
        let base = "https://www.codeiy.com/work/lighthouse-signal/chapter/morning-signal"
        let target = "&roleScene=signal-deck&roleCharacter=keeper#episode-roleplay"
        app.launchEnvironment["FOLIO_ROLEPLAY_TEST_LINK"] = base + "?roleplay=1&latestRevision=9" + target
        app.launch()
        let confirm = app.buttons["roleplay-confirm"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 12))
        let intended = app.buttons["roleplay-scene-signal-deck"]
        let other = app.buttons["roleplay-scene-shore"]
        XCTAssertFalse(intended.exists)
        XCTAssertFalse(other.exists)
        capture("共享场景先确认观看", app)
        confirm.tap()
        let composer = app.descendants(matching: .any)["roleplay-question"].firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 12))
        XCTAssertFalse(other.exists)
        app.buttons["对话选项"].tap()
        XCTAssertTrue(app.buttons["roleplay-share-scene"].waitForExistence(timeout: 8))
        capture("原场景可分享精确链接", app)
        let events = try await roleplayEntryState(site).events
        XCTAssertEqual(events, ["confirm", "open:signal-deck"])
        app.terminate()
        app.launchEnvironment["FOLIO_ROLEPLAY_TEST_LINK"] = base + "?roleplay=1&latestRevision=8" + target
        app.launch()
        XCTAssertTrue(app.staticTexts["分享的这一幕已更新或下线。"].waitForExistence(timeout: 12))
        XCTAssertFalse(confirm.exists)
        XCTAssertFalse(composer.exists)
        let reselect = app.buttons["roleplay-reselect-episode"]
        XCTAssertTrue(reselect.exists)
        capture("过期分享只给恢复入口", app)
        reselect.tap()
        XCTAssertTrue(intended.waitForExistence(timeout: 12))
        XCTAssertTrue(other.exists)
        capture("主动重新选同集场景", app)
        let recoveredEvents = try await roleplayEntryState(site).events
        XCTAssertEqual(recoveredEvents, events)
        app.terminate()
        app.launchEnvironment["FOLIO_SITE_URL"] = try roleplayEntryFixture("entry-withdrawn").absoluteString
        app.launchEnvironment["FOLIO_ROLEPLAY_TEST_LINK"] = base + "?roleplay=1&latestRevision=9" + target
        app.launch()
        XCTAssertTrue(app.staticTexts["分享的这一幕已下线。"].waitForExistence(timeout: 12))
        XCTAssertFalse(app.buttons["roleplay-reselect-episode"].exists)
        XCTAssertFalse(confirm.exists)
        XCTAssertTrue(app.buttons["roleplay-view-work"].exists)
        capture("本集已撤回，提供阅读去向", app)
    }

    @MainActor
    func testRoleplayGuestClaimsOriginalRoomAndRetries() async throws {
        let site = try roleplayEntryFixture("entry-guest")
        try await resetRoleplayEntryFixture(site)
        let app = XCUIApplication()
        app.launchEnvironment["FOLIO_SITE_URL"] = site.absoluteString
        app.launch()
        try await resetFixtureReader(app, site: site, signInAfterLogout: false)
        app.tabBars.buttons["发现"].tap()
        let watch = app.buttons["agent-roleplay-confirm"]
        reveal(watch, app)
        watch.tap()
        let intended = app.buttons["roleplay-scene-signal-deck"]
        XCTAssertTrue(intended.waitForExistence(timeout: 10))
        intended.tap()
        let composer = app.descendants(matching: .any)["roleplay-question"].firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 10))
        composer.tap()
        composer.typeText("Keep the beacon")
        app.buttons["发送"].tap()
        let retry = app.buttons["重试"]
        XCTAssertTrue(retry.waitForExistence(timeout: 10))
        capture("断线后用原消息重试", app)
        retry.tap()
        let answer = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "原会话收到消息。")).firstMatch
        XCTAssertTrue(answer.waitForExistence(timeout: 12))
        composer.tap()
        composer.typeText("Unsent lighthouse draft")
        app.buttons["发送"].tap()
        let login = app.buttons["chat-sign-in"]
        XCTAssertTrue(login.waitForExistence(timeout: 12))
        login.tap()
        try await signIn(app, email: "ios-claim@example.invalid", mailpit: site.absoluteString)
        XCTAssertTrue(answer.waitForExistence(timeout: 12))
        let restored = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value CONTAINS %@", "Unsent lighthouse draft"), object: composer)
        XCTAssertEqual(XCTWaiter.wait(for: [restored], timeout: 12), .completed)
        XCTAssertFalse(app.staticTexts["你，Unsent lighthouse draft"].exists)
        capture("登录后回到原会话和未发草稿", app)
        let claim = try await roleplayEntryState(site)
        XCTAssertTrue(claim.claimed)
        XCTAssertEqual(claim.events, ["confirm", "open:signal-deck", "speak", "speak", "speak"])

        app.navigationBars.firstMatch.buttons.firstMatch.tap()
        try await resetFixtureReader(app, site: site, signInAfterLogout: false)
        try await signIn(app, email: "ios-change@example.invalid", mailpit: site.absoluteString)
        XCTAssertTrue(app.buttons["退出登录"].waitForExistence(timeout: 10))
        app.tabBars.buttons["发现"].tap()
        reveal(watch, app)
        XCTAssertFalse(answer.exists)
        watch.tap()
        XCTAssertTrue(intended.waitForExistence(timeout: 10))
        intended.tap()
        XCTAssertTrue(composer.waitForExistence(timeout: 10))
        XCTAssertFalse((composer.value as? String ?? "").contains("Unsent lighthouse draft"))
        XCTAssertFalse(answer.exists)
        capture("切换账户后原会话和草稿不串号", app)
    }

    @MainActor
    func testDiscoveryWatchActionIsSeparateAndOneShot() async throws {
        let site = try roleplayEntryFixture("entry-oneshot")
        try await resetRoleplayEntryFixture(site)
        let app = XCUIApplication()
        app.launchEnvironment["FOLIO_SITE_URL"] = site.absoluteString
        app.launch()
        try await resetFixtureReader(app, site: site)
        app.tabBars.buttons["发现"].tap()
        let hero = app.buttons["agent-hero"]
        let watch = app.buttons["agent-roleplay-confirm"]
        reveal(hero, app)
        XCTAssertTrue(watch.exists)
        XCTAssertTrue(watch.label.contains("看完了，聊第 2 集"))
        let recentPoster = app.buttons["latest-episode-night-map/first-voyage"]
        let recentWatch = app.buttons["latest-roleplay-confirm-night-map/first-voyage"]
        XCTAssertTrue(recentPoster.exists)
        XCTAssertTrue(recentWatch.exists)
        XCTAssertTrue(recentWatch.label.contains("看完了，聊第 1 集"))
        capture("发现卡的阅读与确认是两个按钮", app)
        hero.tap()
        let chapterRoleplay = app.buttons["chapter-roleplay-entry"]
        reveal(chapterRoleplay, app)
        XCTAssertFalse(app.buttons["roleplay-confirm"].exists)
        var activity = try await roleplayEntryState(site)
        XCTAssertEqual(activity.events, [])
        app.navigationBars.firstMatch.buttons.firstMatch.tap()
        reveal(watch, app)
        watch.doubleTap()
        let composer = app.descendants(matching: .any)["roleplay-question"].firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 12))
        XCTAssertFalse(app.buttons["roleplay-confirm"].exists)
        activity = try await roleplayEntryState(site)
        XCTAssertEqual(activity.events, ["confirm", "open:signal-deck"])
        XCTAssertTrue(app.staticTexts["roleplay-chapter-intro"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["roleplay-change-scene"].exists)
        capture("点一次确认进入同集唯一场景", app)
        app.navigationBars.firstMatch.buttons.firstMatch.tap()
        reveal(watch, app)
        watch.tap()
        XCTAssertTrue(composer.waitForExistence(timeout: 12))
        activity = try await roleplayEntryState(site)
        XCTAssertEqual(activity.events, ["confirm", "open:signal-deck"])
        XCTAssertFalse(app.buttons["companion-actor"].exists)

        composer.tap()
        composer.typeText("stay")
        func exitDialog() -> XCUIElement {
            app.buttons["roleplay-options"].tap()
            app.buttons["结束演绎"].tap()
            let alert = app.alerts["结束这段演绎？"]
            XCTAssertTrue(alert.waitForExistence(timeout: 5))
            return alert
        }
        exitDialog().buttons["取消"].tap()
        XCTAssertEqual(composer.value as? String, "stay")
        activity = try await roleplayEntryState(site)
        XCTAssertEqual(activity.events, ["confirm", "open:signal-deck"])
        exitDialog().buttons["确认结束"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["这段演绎已结束。"].waitForExistence(timeout: 8))
        XCTAssertFalse(composer.exists)
        activity = try await roleplayEntryState(site)
        XCTAssertEqual(activity.events, ["confirm", "open:signal-deck", "exit"])
    }

    @MainActor
    func testOrdinaryRoleplayEntryUsesCancelableWatchSheet() async throws {
        let site = try roleplayEntryFixture("entry-ordinary")
        try await resetRoleplayEntryFixture(site)
        let app = XCUIApplication()
        app.launchEnvironment["FOLIO_SITE_URL"] = site.absoluteString
        app.launch()
        try await resetFixtureReader(app, site: site)
        app.tabBars.buttons["发现"].tap()
        let hero = app.buttons["agent-hero"]
        reveal(hero, app)
        hero.tap()
        let roleplay = app.buttons["chapter-roleplay-entry"]
        reveal(roleplay, app)
        roleplay.tap()
        let confirm = app.buttons["roleplay-confirm"]
        let cancel = app.buttons["roleplay-cancel"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["roleplay-prior"].exists)
        XCTAssertTrue(confirm.label.contains("第 1 集"))
        capture("第一集普通入口用原页短确认且没有之前剧情", app)
        cancel.tap()
        XCTAssertTrue(roleplay.waitForExistence(timeout: 8))
        XCTAssertFalse(confirm.exists)
        var activity = try await roleplayEntryState(site)
        XCTAssertTrue(activity.events.isEmpty)
        roleplay.tap()
        XCTAssertTrue(confirm.waitForExistence(timeout: 10))
        confirm.tap()
        let composer = app.descendants(matching: .any)["roleplay-question"].firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 12))
        activity = try await roleplayEntryState(site)
        XCTAssertEqual(activity.events, ["confirm", "open:signal-deck"])
    }

    private func roleplayEntryFixture(_ mode: String) throws -> URL {
        let env = ProcessInfo.processInfo.environment
        guard env["FOLIO_ACTIVITY_TEST"] == "1", let site = env["FOLIO_SITE_URL"],
              let server = URL(string: site), server.scheme == "http", server.host == "127.0.0.1" else {
            throw XCTSkip("Run against Fixtures/activity_server.py on 127.0.0.1")
        }
        return server.appending(path: mode)
    }

    @MainActor
    private func resetFixtureReader(_ app: XCUIApplication, site: URL, signInAfterLogout: Bool = true) async throws {
        let tabs = app.tabBars.firstMatch
        XCTAssertTrue(tabs.waitForExistence(timeout: 8))
        let accountAlert = app.alerts["读者账户"]
        if accountAlert.exists { accountAlert.buttons["好"].tap() }
        tabs.buttons["我的"].tap()
        let logout = app.buttons["退出登录"]
        if logout.waitForExistence(timeout: 3) {
            reveal(logout, app)
            logout.tap()
            app.buttons["确认退出"].tap()
        }
        XCTAssertTrue(app.buttons["邮箱验证码登录"].waitForExistence(timeout: 10))
        if signInAfterLogout {
            try await signIn(app, email: "ios-entry@example.invalid", mailpit: site.absoluteString)
            XCTAssertTrue(logout.waitForExistence(timeout: 10))
        }
    }

    private struct RoleplayEntryFixtureState: Decodable {
        let events: [String]
        let claimed: Bool
        let statusCalls: Int
    }

    @MainActor
    private func resetRoleplayEntryFixture(_ site: URL) async throws {
        var request = URLRequest(url: site.appending(path: "ios-account/fixture-reset"))
        request.httpMethod = "POST"
        request.httpBody = Data("{}".utf8)
        let (_, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
    }

    @MainActor
    private func roleplayEntryState(_ site: URL) async throws -> RoleplayEntryFixtureState {
        let (data, _) = try await URLSession.shared.data(from: site.appending(path: "ios-account/fixture-state"))
        return try JSONDecoder().decode(RoleplayEntryFixtureState.self, from: data)
    }

    @MainActor
    private func fixtureWatchCount(_ site: URL) async throws -> Int {
        struct WatchCount: Decodable { let confirmations: Int }
        let (data, _) = try await URLSession.shared.data(from: site.appending(path: "ios-account/fixture-watch-count"))
        return try JSONDecoder().decode(WatchCount.self, from: data).confirmations
    }

    @MainActor
    func testRoleplayEpisodeCompanionKeepsRoomAndDraft() async throws {
        let app = try await openRoleplayActionFixture()
        let roleDraft = app.descendants(matching: .any)["roleplay-question"].firstMatch
        let plotDraft = app.descendants(matching: .any)["exploration-question"].firstMatch
        let original = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "我一直守在这座塔上。")).firstMatch
        let later = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "后续剧情不应出现在这里。")).firstMatch
        let plotReply = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "这集只出现了一盏值夜灯。")).firstMatch
        roleDraft.tap()
        roleDraft.typeText("bridge-note")
        let savedRoleDraft = roleDraft.value as? String
        XCTAssertTrue(savedRoleDraft?.contains("bridge-note") == true)

        func openCompanion() {
            let link = app.descendants(matching: .any)["roleplay-episode-companion"].firstMatch
            XCTAssertTrue(link.waitForExistence(timeout: 5))
            XCTAssertTrue(link.isHittable)
            XCTAssertGreaterThanOrEqual(link.frame.height, 44)
            link.tap()
        }
        openCompanion()
        XCTAssertTrue(plotDraft.waitForExistence(timeout: 10))
        let watch = app.buttons["exploration-confirm-episode"].firstMatch
        XCTAssertTrue(watch.waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["发送"].isEnabled)
        XCTAssertFalse((plotDraft.value as? String ?? "").contains("bridge-note"))
        XCTAssertFalse(later.exists)
        XCTAssertFalse(original.exists)
        watch.tap()
        let scope = app.descendants(matching: .any)["exploration-scope"].firstMatch
        let scoped = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label CONTAINS %@", "第 1 集"), object: scope)
        XCTAssertEqual(XCTWaiter.wait(for: [scoped], timeout: 10), .completed)
        capture("从角色房间切到本集剧情陪聊", app)

        let suggestion = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "chat-suggestion-")).firstMatch
        XCTAssertTrue(suggestion.waitForExistence(timeout: 6))
        let question = suggestion.label
        suggestion.tap()
        XCTAssertEqual(plotDraft.value as? String, question)
        XCTAssertFalse(plotReply.exists)
        app.buttons["发送"].tap()
        XCTAssertTrue(plotReply.waitForExistence(timeout: 10))
        XCTAssertFalse(later.exists)
        app.navigationBars.firstMatch.buttons.firstMatch.tap()
        XCTAssertTrue(original.waitForExistence(timeout: 10))
        XCTAssertEqual(roleDraft.value as? String, savedRoleDraft)

        openCompanion()
        XCTAssertTrue(plotReply.waitForExistence(timeout: 10))
        XCTAssertFalse(watch.exists)
        XCTAssertFalse(later.exists)
        XCTAssertFalse(original.exists)
        let site = try XCTUnwrap(ProcessInfo.processInfo.environment["FOLIO_SITE_URL"].flatMap(URL.init(string:)))
        let confirmations = try await fixtureWatchCount(site.appending(path: "reroll"))
        XCTAssertEqual(confirmations, 1)

        let unsafe = "wrong chapter fixture"
        plotDraft.tap()
        plotDraft.typeText(unsafe)
        app.buttons["发送"].tap()
        XCTAssertTrue(app.staticTexts["本集对话已经变化，可以重新发送。"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["另一集的会话不应出现。"].exists)
        XCTAssertEqual(plotDraft.value as? String, unsafe)
        plotDraft.tap()
        plotDraft.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: unsafe.count))
        plotDraft.typeText("A safe new question")
        app.buttons["发送"].tap()
        XCTAssertTrue(plotReply.waitForExistence(timeout: 10))
    }

    @MainActor
    func testRoleplayRerollRetriesWithoutReplacingUntilSuccess() async throws {
        let app = try await openRoleplayActionFixture()
        let draft = app.descendants(matching: .any)["roleplay-question"].firstMatch
        let old = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "我一直守在这座塔上。")).firstMatch
        let new = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "我守到晨班来接。")).firstMatch
        let earlier = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "只看得见海面。")).firstMatch
        let draftMarker = String(Int.random(in: 10_000_000...99_999_999))
        draft.tap()
        draft.typeText(draftMarker)
        let enteredDraft = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value CONTAINS %@", draftMarker), object: draft)
        XCTAssertEqual(XCTWaiter.wait(for: [enteredDraft], timeout: 5), .completed)
        let savedDraft = try XCTUnwrap(draft.value as? String)
        app.buttons["roleplay-options"].tap()
        let replacement = app.descendants(matching: .any)["roleplay-reroll"].firstMatch
        XCTAssertTrue(replacement.waitForExistence(timeout: 5))
        replacement.tap()
        let dialog = app.alerts["换个说法？"].firstMatch
        XCTAssertTrue(dialog.waitForExistence(timeout: 5))
        XCTAssertTrue(dialog.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "按一次正常发言计费")).firstMatch.exists)
        dialog.buttons["取消"].firstMatch.tap()
        XCTAssertTrue(old.exists)
        XCTAssertFalse(new.exists)

        reveal(old, app)
        old.press(forDuration: 1)
        let copy = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "复制")).firstMatch
        let inlineReplacement = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "换个说法")).firstMatch
        XCTAssertTrue(copy.waitForExistence(timeout: 5), "Long-press should open the reply menu.")
        XCTAssertTrue(inlineReplacement.waitForExistence(timeout: 5), "The latest reply menu should offer a replacement.")
        inlineReplacement.tap()
        XCTAssertTrue(dialog.waitForExistence(timeout: 5))
        let confirm = dialog.buttons["roleplay-confirm-reroll"].firstMatch
        let confirmReady = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "hittable == true AND enabled == true"), object: confirm)
        XCTAssertEqual(XCTWaiter.wait(for: [confirmReady], timeout: 5), .completed)
        confirm.tap()
        let retry = app.buttons["roleplay-retry-reroll"].firstMatch
        reveal(retry, app)
        XCTAssertTrue(retry.isEnabled)
        XCTAssertTrue(old.exists)
        XCTAssertFalse(new.exists)
        XCTAssertEqual(draft.value as? String, savedDraft)
        capture("换句未成功时保留原回复", app)
        retry.tap()
        XCTAssertTrue(new.waitForExistence(timeout: 10))
        XCTAssertFalse(old.exists)
        XCTAssertTrue(earlier.exists)
        XCTAssertEqual(draft.value as? String, savedDraft)
        XCTAssertEqual(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "塔上还有人吗？")).count, 1)
        capture("换句成功后只保留新回复", app)
        app.buttons["roleplay-options"].tap()
        XCTAssertFalse(replacement.exists)
    }

    @MainActor
    private func openRoleplayActionFixture() async throws -> XCUIApplication {
        let env = ProcessInfo.processInfo.environment
        guard env["FOLIO_ACTIVITY_TEST"] == "1", let site = env["FOLIO_SITE_URL"],
              let server = URL(string: site), server.scheme == "http", server.host == "127.0.0.1" else {
            throw XCTSkip("Run against Fixtures/activity_server.py on 127.0.0.1")
        }
        let app = XCUIApplication()
        app.launchEnvironment["FOLIO_SITE_URL"] = server.appending(path: "reroll").absoluteString
        app.launch()
        let tabs = app.tabBars.firstMatch
        XCTAssertTrue(tabs.waitForExistence(timeout: 10))
        tabs.buttons["我的"].tap()
        let logout = app.buttons["退出登录"]
        if logout.waitForExistence(timeout: 3) {
            reveal(logout, app)
            logout.tap()
            app.buttons["确认退出"].tap()
        }
        XCTAssertTrue(app.buttons["邮箱验证码登录"].waitForExistence(timeout: 10))
        try await signIn(app, email: "ios-reroll@example.invalid", mailpit: site)
        XCTAssertTrue(logout.waitForExistence(timeout: 10))
        tabs.buttons["对话"].tap()
        let role = app.buttons["activity-conversation-roleplay/lighthouse-signal/empty-beacon/17ef9383-5753-4e06-a79c-50cd72f39101"]
        XCTAssertTrue(role.waitForExistence(timeout: 10))
        role.tap()
        XCTAssertTrue(app.descendants(matching: .any)["roleplay-question"].firstMatch.waitForExistence(timeout: 10))
        return app
    }

    @MainActor
    func testCatalogChatComposer() throws {
        let app = XCUIApplication()
        if let site = ProcessInfo.processInfo.environment["FOLIO_SITE_URL"] {
            app.launchEnvironment["FOLIO_SITE_URL"] = site
        }
        app.launch()
        app.tabBars.buttons["书库"].tap()
        let work = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "world-")).firstMatch
        guard work.waitForExistence(timeout: 20) else { return XCTFail("作品列表未加载") }
        work.tap()
        let entry = app.buttons["exploration-entry"].firstMatch
        reveal(entry, app)
        XCTAssertFalse(app.descendants(matching: .any)["exploration-question"].exists)
        entry.tap()
        let field = app.descendants(matching: .any)["exploration-question"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 12))
        XCTAssertTrue(field.isHittable)
        XCTAssertTrue(app.staticTexts["exploration-scope"].waitForExistence(timeout: 4))
        XCTAssertFalse(app.staticTexts["剧情解读"].exists)
        field.tap()
        field.typeText("Why?")
        XCTAssertTrue(field.isHittable)
        XCTAssertFalse(app.tabBars.firstMatch.exists && app.tabBars.firstMatch.isHittable)
        capture("作品对话输入", app)
        app.navigationBars.firstMatch.buttons.firstMatch.tap()
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(entry.waitForExistence(timeout: 5))
        entry.tap()
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        XCTAssertEqual(field.value as? String, "Why?")
    }

    @MainActor
    func testSceneExplorationEntry() {
        let app = XCUIApplication()
        if let site = ProcessInfo.processInfo.environment["FOLIO_SITE_URL"] {
            app.launchEnvironment["FOLIO_SITE_URL"] = site
        }
        app.launch()
        app.tabBars.buttons["书库"].tap()
        let world = app.buttons["world-cowboy-bebop-tv"]
        reveal(world, app)
        world.tap()
        let worldExplore = app.buttons["exploration-entry"]
        reveal(worldExplore, app)
        worldExplore.tap()
        let title = app.navigationBars["聊聊《星际牛仔》"]
        XCTAssertTrue(title.waitForExistence(timeout: 8))
        title.buttons.firstMatch.tap()
        let chapter = app.buttons["entry-asteroid-blues"]
        reveal(chapter, app)
        chapter.tap()
        let scene = app.buttons["entry-bar-visit"]
        reveal(scene, app)
        scene.tap()
        XCTAssertTrue(app.navigationBars["两人走进酒吧"].waitForExistence(timeout: 8))
        let sceneExplore = app.buttons["exploration-entry"]
        reveal(sceneExplore, app)
        sceneExplore.tap()
        XCTAssertTrue(app.descendants(matching: .any)["exploration-question"].firstMatch.waitForExistence(timeout: 8))
        XCTAssertFalse(app.staticTexts["exploration-login"].exists)
        capture("从场景进入探索", app)
    }

    @MainActor
    func testDiscoveryNavigationAndAgentEntry() {
        let environment = ProcessInfo.processInfo.environment
        let usesActivityFixture = environment["FOLIO_ACTIVITY_TEST"] == "1"
        let app = XCUIApplication()
        if let site = environment["FOLIO_SITE_URL"] {
            app.launchEnvironment["FOLIO_SITE_URL"] = site
        }
        app.launch()

        let tabs = app.tabBars.firstMatch
        XCTAssertEqual(tabs.buttons.allElementsBoundByIndex.map(\.label), ["发现", "书库", "对话", "我的"])
        let brand = app.descendants(matching: .any)["folio-brand"].firstMatch
        XCTAssertTrue(brand.waitForExistence(timeout: 12))
        XCTAssertTrue(brand.label.contains("Folio 时光"))

        let profile = app.buttons["home-profile"]
        XCTAssertTrue(profile.waitForExistence(timeout: 8))
        profile.tap()
        XCTAssertTrue(tabs.buttons["我的"].isSelected)
        tabs.buttons["发现"].tap()

        let hero = app.buttons["agent-hero"]
        XCTAssertTrue(hero.waitForExistence(timeout: 15))
        let reading = hero.label.contains("查看本集")
        capture("发现", app)
        hero.tap()
        if reading {
            XCTAssertTrue(app.buttons["chapter-roleplay-entry"].waitForExistence(timeout: 15))
            XCTAssertFalse(app.buttons["roleplay-confirm"].exists)
        } else {
            let companion = app.navigationBars.matching(NSPredicate(format: "identifier BEGINSWITH %@", "聊聊《")).firstMatch
            XCTAssertTrue(companion.waitForExistence(timeout: 15))
            XCTAssertFalse(tabs.exists && tabs.isHittable)
        }
        app.navigationBars.firstMatch.buttons.firstMatch.tap()
        XCTAssertTrue(tabs.waitForExistence(timeout: 8))
        XCTAssertTrue(tabs.buttons["发现"].isSelected)

        tabs.buttons["书库"].tap()
        let search = app.textFields["catalog-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 12))
        let excluded = app.buttons["world-lighthouse-signal"]
        let match = app.buttons[usesActivityFixture ? "world-night-map" : "world-cowboy-bebop-tv"]
        if usesActivityFixture { XCTAssertTrue(excluded.waitForExistence(timeout: 8)) }
        search.tap()
        search.typeText(usesActivityFixture ? "2025" : "1998")
        XCTAssertTrue(match.waitForExistence(timeout: 8))
        XCTAssertFalse(excluded.exists)
        capture("搜索作品", app)
    }

    @MainActor
    func testCatalogFiltersAndIndependentTabHistory() {
        let app = XCUIApplication()
        if let site = ProcessInfo.processInfo.environment["FOLIO_SITE_URL"] {
            app.launchEnvironment["FOLIO_SITE_URL"] = site
        }
        app.launch()

        let tabs = app.tabBars.firstMatch
        tabs.buttons["我的"].tap()
        XCTAssertTrue(app.buttons["邮箱验证码登录"].waitForExistence(timeout: 12),
            "Capture the guest home on a fresh simulator")
        capture("我的 · 未登录", app)

        let search = app.textFields["catalog-search"]
        func filterByWork(_ title: String) -> Bool {
            let filter = app.descendants(matching: .any)["directory-work-filter"].firstMatch
            guard filter.waitForExistence(timeout: 12) else {
                XCTFail("找不到按作品筛选菜单")
                return false
            }
            filter.tap()
            let options = app.buttons.matching(NSPredicate(
                format: "NOT (identifier BEGINSWITH %@) AND (label == %@ OR label == %@ OR label CONTAINS %@)",
                "entry-", "全部作品", title, " · "))
            guard options["全部作品"].waitForExistence(timeout: 5) else {
                XCTFail("作品筛选菜单没有打开")
                return false
            }
            let item = options.matching(NSPredicate(
                format: "label == %@ OR label BEGINSWITH %@", title, title + " · ")).firstMatch
            let appFrame = app.frame
            let origin = app.coordinate(withNormalizedOffset: .zero)
            for _ in 0..<12 {
                if item.exists, item.isHittable {
                    item.tap()
                    return true
                }
                let visibleMenu = options.allElementsBoundByIndex.lazy.filter(\.isHittable)
                    .map(\.frame).reduce(CGRect.null) { $0.union($1) }
                    .intersection(appFrame)
                guard !visibleMenu.isNull, visibleMenu.height >= 88 else { break }
                let x = visibleMenu.midX - appFrame.minX
                let y = visibleMenu.minY - appFrame.minY
                let start = origin.withOffset(CGVector(dx: x, dy: y + visibleMenu.height * 0.82))
                let end = origin.withOffset(CGVector(dx: x, dy: y + visibleMenu.height * 0.19))
                start.press(forDuration: 0.06, thenDragTo: end)
            }
            XCTFail("在作品筛选菜单中找不到\(title)")
            return false
        }

        func dismissSearchKeyboard() {
            let keyboard = app.keyboards.firstMatch
            guard keyboard.exists else { return }
            search.typeText("\n")
            if !keyboard.waitForNonExistence(timeout: 2) { app.swipeDown() }
            XCTAssertTrue(keyboard.waitForNonExistence(timeout: 4), "离开搜索结果前应收起键盘")
        }

        tabs.buttons["书库"].tap()
        XCTAssertTrue(app.navigationBars["书库"].waitForExistence(timeout: 8))
        app.buttons["library-section-cast"].tap()
        guard filterByWork("星际牛仔") else { return }
        let spike = app.buttons["entry-spike"]
        XCTAssertTrue(spike.waitForExistence(timeout: 8))
        capture("本剧角色", app)

        search.tap()
        search.typeText("Bebop")
        XCTAssertTrue(spike.waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["entry-asimov"].exists)
        dismissSearchKeyboard()
        spike.tap()
        let person = app.navigationBars["斯派克"]
        XCTAssertTrue(person.waitForExistence(timeout: 12))

        tabs.buttons["对话"].tap()
        XCTAssertTrue(app.navigationBars["对话"].waitForExistence(timeout: 8))
        app.buttons["activity-filter-roleplay"].tap()
        tabs.buttons["书库"].tap()
        XCTAssertTrue(person.waitForExistence(timeout: 8))
        person.buttons.firstMatch.tap()
        XCTAssertTrue(spike.waitForExistence(timeout: 8))
        XCTAssertEqual(search.value as? String, "Bebop")
        XCTAssertFalse(app.buttons["entry-asimov"].exists)
        app.buttons["清除搜索"].tap()
        dismissSearchKeyboard()

        app.buttons["library-section-episodes"].tap()
        guard filterByWork("星际牛仔") else { return }
        let episode = app.buttons["entry-asteroid-blues"]
        XCTAssertTrue(episode.waitForExistence(timeout: 8))
        capture("分集书库", app)

        search.tap()
        search.typeText("unmatched-query")
        let noMatches = app.staticTexts["没找到匹配的作品、角色或章节，试试换个关键词。"]
        XCTAssertTrue(noMatches.waitForExistence(timeout: 8))
        XCTAssertFalse(episode.exists)
        app.buttons["清除搜索"].tap()
        XCTAssertTrue(episode.waitForExistence(timeout: 8))
        dismissSearchKeyboard()
        episode.tap()
        let chapter = app.buttons["entry-bar-visit"]
        XCTAssertTrue(chapter.waitForExistence(timeout: 12))

        tabs.buttons["对话"].tap()
        XCTAssertTrue(app.buttons["activity-filter-roleplay"].isSelected)
        tabs.buttons["书库"].tap()
        XCTAssertTrue(chapter.waitForExistence(timeout: 8))
        app.navigationBars.firstMatch.buttons.firstMatch.tap()
        XCTAssertTrue(episode.waitForExistence(timeout: 8))
    }

    @MainActor
    func testAuthenticatedExplorationJourney() async throws {
        let env = ProcessInfo.processInfo.environment
        guard let site = env["FOLIO_SITE_URL"], let mailpit = env["FOLIO_EXPLORATION_MAILPIT_URL"] else {
            throw XCTSkip("Set FOLIO_SITE_URL and FOLIO_EXPLORATION_MAILPIT_URL for the isolated demo")
        }
        let app = XCUIApplication()
        app.launchEnvironment["FOLIO_SITE_URL"] = site
        app.launch()

        func openWorld() {
            app.tabBars.buttons["书库"].tap()
            let world = app.buttons["world-cowboy-bebop-tv"]
            reveal(world, app)
            world.tap()
        }

        func openHistory() {
            let entry = app.buttons["exploration-entry"]
            reveal(entry, app)
            entry.tap()
        }

        openWorld()
        openHistory()
        let login = app.buttons["chat-sign-in"]
        XCTAssertTrue(login.waitForExistence(timeout: 12))
        login.tap()
        let guest = app.staticTexts["exploration-login"]
        XCTAssertTrue(guest.waitForExistence(timeout: 12), "Use a fresh simulator for a new reader")
        let email = "folio-ios-" + UUID().uuidString.lowercased().prefix(8) + "@example.invalid"
        try await signIn(app, email: email, mailpit: mailpit)

        let composers = app.descendants(matching: .any).matching(identifier: "exploration-question")
        let composer = composers.firstMatch
        guard composer.waitForExistence(timeout: 25) else {
            XCTFail("The reader signed in but the exploration composer did not appear")
            return
        }
        let world = app.navigationBars["星际牛仔"]
        app.navigationBars["聊聊《星际牛仔》"].buttons.firstMatch.tap()
        XCTAssertTrue(world.waitForExistence(timeout: 12))
        XCTAssertFalse(composer.exists)
        openHistory()
        XCTAssertTrue(composer.waitForExistence(timeout: 12))
        XCTAssertEqual(composers.count, 1)
        let question = "阿西莫夫和卡特琳娜在哪儿见买家？带我回那一幕。"
        composer.tap()
        composer.typeText(question)
        app.buttons["发送"].tap()
        let answer = app.descendants(matching: .any)["exploration-latest-answer"].firstMatch
        XCTAssertTrue(answer.waitForExistence(timeout: 180))
        XCTAssertTrue(app.navigationBars["聊聊《星际牛仔》"].exists)
        XCTAssertFalse(app.tabBars.firstMatch.exists && app.tabBars.firstMatch.isHittable)
        capture("从作品进入独立对话", app)
        app.terminate()
        app.launch()
        openWorld()
        openHistory()
        XCTAssertTrue(app.staticTexts["你，" + question].waitForExistence(timeout: 20))
        XCTAssertTrue(answer.waitForExistence(timeout: 20))
        capture("恢复原生作品探索回答", app)
        let sources = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "回看线索")).firstMatch
        reveal(sources, app)
        sources.tap()
        let scene = app.buttons["exploration-card-scene"].firstMatch
        guard scene.waitForExistence(timeout: 15) else { XCTFail("展开后没有原场景链接"); return }
        reveal(scene, app)
        scene.tap()
        let scenePage = app.navigationBars["两人走进酒吧"]
        XCTAssertTrue(scenePage.waitForExistence(timeout: 15))
        XCTAssertFalse(composer.exists)
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 5))
        capture("原生证据卡跳转", app)
        app.tabBars.buttons["我的"].tap()
        let logout = app.buttons["退出登录"].firstMatch
        reveal(logout, app)
        logout.tap()
        let confirm = app.buttons["确认退出"].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        confirm.tap()
        XCTAssertTrue(app.buttons["邮箱验证码登录"].waitForExistence(timeout: 12))
        try await signIn(app, email: email, mailpit: mailpit)
        XCTAssertTrue(app.buttons["退出登录"].waitForExistence(timeout: 15))
        app.tabBars.buttons["书库"].tap()
        XCTAssertTrue(scenePage.waitForExistence(timeout: 12))
        openHistory()
        XCTAssertTrue(composer.waitForExistence(timeout: 12))
        XCTAssertEqual(composers.count, 1)
        let followup = "他俩到底想卖什么？"
        composer.tap()
        composer.typeText(followup)
        app.buttons["发送"].tap()
        XCTAssertTrue(app.staticTexts["你，" + followup].waitForExistence(timeout: 15))
        XCTAssertTrue(answer.waitForExistence(timeout: 180))
        XCTAssertFalse(app.tabBars.firstMatch.exists && app.tabBars.firstMatch.isHittable)
        capture("从场景进入独立对话", app)
        app.navigationBars.firstMatch.buttons.firstMatch.tap()
        XCTAssertTrue(scenePage.waitForExistence(timeout: 8))
    }

    @MainActor private func signIn(_ app: XCUIApplication, email: String, mailpit: String) async throws {
        app.buttons["邮箱验证码登录"].tap()
        let emailField = app.textFields["邮箱"]
        XCTAssertTrue(emailField.waitForExistence(timeout: 5))
        emailField.tap()
        emailField.typeText(email)
        app.buttons["发送验证码"].tap()

        let otpField = app.textFields["6 位验证码"]
        XCTAssertTrue(otpField.waitForExistence(timeout: 15))
        let otp = try await verificationCode(for: email, mailpit: mailpit)
        otpField.tap()
        otpField.typeText(otp)
        app.buttons["验证码登录"].tap()
    }

    @MainActor
    func testGuestChatFromDiscovery() async throws {
        let env = ProcessInfo.processInfo.environment
        guard env["FOLIO_GUEST_TEST"] == "1", let site = env["FOLIO_SITE_URL"],
              let mailpit = env["FOLIO_EXPLORATION_MAILPIT_URL"] else {
            throw XCTSkip("Requires an isolated ten-turn trial and local Mailpit")
        }
        let app = XCUIApplication()
        app.launchEnvironment["FOLIO_SITE_URL"] = site
        let composer = app.descendants(matching: .any)["exploration-question"].firstMatch
        let send = app.buttons["发送"]
        let login = app.buttons["chat-sign-in"]
        func openChat() {
            app.launch()
            let hero = app.buttons["agent-hero"]
            XCTAssertTrue(hero.waitForExistence(timeout: 12))
            let companion = app.buttons["episode-companion"]
            let entry = companion.exists ? companion : hero
            reveal(entry, app)
            entry.tap()
            XCTAssertTrue(composer.waitForExistence(timeout: 8))
            XCTAssertFalse(app.staticTexts["exploration-login"].exists)
        }
        func ask(_ text: String) {
            composer.tap()
            composer.typeText(text)
            XCTAssertTrue(send.waitForExistence(timeout: 5))
            send.tap()
        }
        openChat()
        capture("游客直接进入剧情陪聊", app)
        ask("主角是谁？")
        // Optional local fixture drops the first receipt and fails the first model attempt.
        if env["FOLIO_RETRY_TEST"] == "1" {
            let retry = app.buttons["重试"].firstMatch
            XCTAssertTrue(retry.waitForExistence(timeout: 12))
            retry.tap()
            XCTAssertTrue(app.staticTexts["这次没能收到回答。"].waitForExistence(timeout: 12))
            XCTAssertTrue(app.buttons["编辑"].exists)
            retry.tap()
            XCTAssertEqual(app.staticTexts.matching(NSPredicate(format: "label == %@", "你，主角是谁？")).count, 1)
        }
        let answer = app.descendants(matching: .any)["exploration-latest-answer"].firstMatch
        XCTAssertTrue(answer.waitForExistence(timeout: 90))
        app.terminate()
        openChat()
        XCTAssertTrue(app.staticTexts["你，主角是谁？"].waitForExistence(timeout: 12))
        ask("最喜欢什么？")
        XCTAssertTrue(app.staticTexts["你，最喜欢什么？"].waitForExistence(timeout: 12))
        XCTAssertTrue(answer.waitForExistence(timeout: 90))
        for turn in 3...10 {
            let text = "再聊第\(turn)个细节"
            ask(text)
            XCTAssertTrue(app.staticTexts["你，" + text].waitForExistence(timeout: 12))
            XCTAssertTrue(answer.waitForExistence(timeout: 90))
        }
        let nextQuestion = "为什么？"
        ask(nextQuestion)
        XCTAssertTrue(login.waitForExistence(timeout: 12))
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == %@", "登录继续聊"), object: login)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 12), .completed)
        XCTAssertEqual(composer.value as? String, nextQuestion)
        capture("试聊用完保留问题", app)
        login.tap()
        let email = "trial-" + UUID().uuidString.lowercased().prefix(8) + "@example.invalid"
        try await signIn(app, email: email, mailpit: mailpit)
        let skip = app.buttons["跳过，仅保留在本机"]
        if skip.waitForExistence(timeout: 3) { skip.tap() }
        XCTAssertTrue(app.staticTexts["你，最喜欢什么？"].waitForExistence(timeout: 15))
        XCTAssertEqual(composer.value as? String, nextQuestion)
        XCTAssertFalse(app.staticTexts["你，" + nextQuestion].exists)
        XCTAssertFalse(login.exists)
        send.tap()
        XCTAssertTrue(app.staticTexts["你，" + nextQuestion].waitForExistence(timeout: 15))
        capture("登录后继续原对话", app)
    }

    @MainActor
    func testGuestEpisodeFromDiscovery() throws {
        let env = ProcessInfo.processInfo.environment
        guard env["FOLIO_GUEST_ROLE_TEST"] == "1", let site = env["FOLIO_SITE_URL"] else {
            throw XCTSkip("Requires an isolated aired episode with a playable scene")
        }
        let app = XCUIApplication()
        app.launchEnvironment["FOLIO_SITE_URL"] = site
        app.launch()
        let prior = app.buttons["agent-roleplay-prior"]
        let companion = prior.exists ? prior : app.buttons["episode-companion"]
        reveal(companion, app)
        companion.tap()
        let scope = app.staticTexts["exploration-scope"]
        XCTAssertTrue(scope.waitForExistence(timeout: 8))
        let confirm = app.buttons["roleplay-confirm"]
        XCTAssertFalse(confirm.exists)
        app.navigationBars.firstMatch.buttons.firstMatch.tap()
        let watch = app.buttons["agent-roleplay-confirm"]
        reveal(watch, app)
        watch.tap()
        let composer = app.descendants(matching: .any)["roleplay-question"].firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 10))
        XCTAssertFalse(confirm.exists)
        XCTAssertFalse(app.tabBars.firstMatch.exists && app.tabBars.firstMatch.isHittable)
        XCTAssertFalse(app.staticTexts["exploration-login"].exists)
        XCTAssertFalse(app.buttons["发送"].isEnabled, "进入唯一场景时保留空草稿")
        XCTAssertTrue(app.staticTexts["roleplay-episode-heading"].exists)
        let source = app.buttons["原作出处"].firstMatch
        if source.exists {
            source.tap()
            let close = app.buttons["关闭"]
            XCTAssertTrue(close.waitForExistence(timeout: 5))
            close.tap()
            XCTAssertTrue(composer.waitForExistence(timeout: 5))
            XCTAssertTrue(composer.isEnabled)
        }
        capture("单幕开场", app)
        let chip = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "chat-suggestion-")).firstMatch
        XCTAssertTrue(chip.waitForExistence(timeout: 4))
        let prompt = chip.label
        chip.tap()
        XCTAssertEqual(composer.value as? String, prompt)
        XCTAssertFalse(chip.exists)
        app.buttons["发送"].tap()
        let message = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", prompt)).firstMatch
        XCTAssertTrue(message.waitForExistence(timeout: 5))
        XCTAssertFalse(chip.exists)
        XCTAssertFalse(app.buttons["chat-sign-in"].exists)
        capture("游客和角色对话", app)
        app.navigationBars.firstMatch.buttons.firstMatch.tap()
        reveal(watch, app)
        watch.tap()
        XCTAssertTrue(composer.waitForExistence(timeout: 10))
        XCTAssertFalse(confirm.exists)
        XCTAssertTrue(message.waitForExistence(timeout: 8))
        XCTAssertFalse(chip.exists)
    }

    @MainActor private func verificationCode(for email: String, mailpit: String) async throws -> String {
        struct Search: Decodable {
            struct Message: Decodable { let ID: String }
            let messages: [Message]
        }
        struct Message: Decodable { let Text: String }

        let base = try XCTUnwrap(URL(string: mailpit))
        var search = try XCTUnwrap(URLComponents(
            url: base.appending(path: "api/v1/search"), resolvingAgainstBaseURL: false))
        search.queryItems = [URLQueryItem(name: "query", value: "to:" + email),
            URLQueryItem(name: "limit", value: "1")]
        let searchURL = try XCTUnwrap(search.url)
        for _ in 0..<20 {
            let (body, response) = try await URLSession.shared.data(from: searchURL)
            if (response as? HTTPURLResponse)?.statusCode == 200,
               let id = try JSONDecoder().decode(Search.self, from: body).messages.first?.ID {
                let (message, response) = try await URLSession.shared.data(
                    from: base.appending(path: "api/v1/message/" + id))
                if (response as? HTTPURLResponse)?.statusCode == 200 {
                    let text = try JSONDecoder().decode(Message.self, from: message).Text
                    if let code = text.range(of: #"(?<![0-9])[0-9]{6}(?![0-9])"#,
                        options: .regularExpression) {
                        return String(text[code])
                    }
                }
            }
            try await Task.sleep(for: .seconds(1))
        }
        XCTFail("No verification message arrived in the local Mailpit inbox")
        throw URLError(.timedOut)
    }

    @MainActor private func reveal(_ element: XCUIElement, _ app: XCUIApplication) {
        XCTAssertTrue(element.waitForExistence(timeout: 8))
        for _ in 0..<10 {
            if element.isHittable && app.frame.insetBy(dx: 0, dy: 95).contains(element.frame.center) { return }
            app.swipeUp()
        }
        XCTAssertTrue(element.isHittable)
    }
    @MainActor private func capture(_ name: String, _ app: XCUIApplication) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
private extension CGRect {
    var center: CGPoint { CGPoint(x: midX, y: midY) }
}
