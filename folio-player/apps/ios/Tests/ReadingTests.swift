import XCTest

final class ReadingTests: XCTestCase {
    @MainActor
    func testPublishedReadingJourney() throws {
        let app = XCUIApplication()
        if let site = ProcessInfo.processInfo.environment["FOLIO_SITE_URL"] {
            app.launchEnvironment["FOLIO_SITE_URL"] = site
        }
        app.launch()
        app.tabBars.buttons["作品"].tap()
        let world = app.buttons["world-tidepost"]
        XCTAssertTrue(world.waitForExistence(timeout: 20), "需要可访问的已发布作品接口")
        capture("作品目录", app)
        world.tap()
        let mio = app.buttons["entry-mio"]
        reveal(mio, app)
        mio.tap()
        let chapter = app.buttons["entry-last-ferry"]
        reveal(chapter, app)
        chapter.tap()
        let save = app.buttons["加入书架"]
        let remove = app.buttons["移出书架"]
        XCTAssertTrue(save.waitForExistence(timeout: 5) || remove.exists)
        if save.exists { save.tap() }
        let scene = app.buttons["entry-ferry-register"]
        reveal(scene, app)
        scene.tap()
        let back = app.buttons["回到章节"]
        XCTAssertTrue(back.waitForExistence(timeout: 8))
        back.tap()
        let paragraph = app.staticTexts["passage-missing-ticket"]
        XCTAssertTrue(paragraph.waitForExistence(timeout: 8))
        XCTAssertTrue(paragraph.isHittable)
        XCTAssertLessThan(paragraph.frame.minY, app.frame.height / 3)
        capture("回到章节", app)
        app.terminate()
        app.launch()
        app.tabBars.buttons["我的"].tap()
        let resume = app.buttons["continue-reading"]
        XCTAssertTrue(resume.waitForExistence(timeout: 8))
        XCTAssertTrue(resume.label.contains("末班渡船"))
        resume.tap()
        XCTAssertTrue(remove.waitForExistence(timeout: 8))
        XCTAssertTrue(paragraph.isHittable)
        XCTAssertLessThan(paragraph.frame.minY, app.frame.height / 3)
    }

    @MainActor
    func testCatalogChatComposer() throws {
        let app = XCUIApplication()
        if let site = ProcessInfo.processInfo.environment["FOLIO_SITE_URL"] {
            app.launchEnvironment["FOLIO_SITE_URL"] = site
        }
        app.launch()
        app.tabBars.buttons["作品"].tap()
        let work = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "world-")).firstMatch
        guard work.waitForExistence(timeout: 20) else { return XCTFail("作品列表未加载") }
        work.tap()
        let entry = app.buttons["exploration-entry"].firstMatch
        reveal(entry, app)
        entry.tap()
        let field = app.descendants(matching: .any)["exploration-question"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 12))
        XCTAssertTrue(field.isHittable)
        XCTAssertTrue(app.staticTexts["exploration-scope"].waitForExistence(timeout: 4))
        XCTAssertFalse(app.staticTexts["剧情解读"].exists)
        field.tap()
        field.typeText("Why?")
        XCTAssertTrue(field.isHittable)
        capture("作品对话输入", app)
    }

    @MainActor
    func testSceneExplorationEntry() {
        let app = XCUIApplication()
        if let site = ProcessInfo.processInfo.environment["FOLIO_SITE_URL"] {
            app.launchEnvironment["FOLIO_SITE_URL"] = site
        }
        app.launch()
        app.tabBars.buttons["作品"].tap()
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
        let app = XCUIApplication()
        if let site = ProcessInfo.processInfo.environment["FOLIO_SITE_URL"] {
            app.launchEnvironment["FOLIO_SITE_URL"] = site
        }
        app.launch()

        let tabs = app.tabBars.firstMatch
        XCTAssertEqual(tabs.buttons.allElementsBoundByIndex.map(\.label), ["发现", "作品", "角色", "故事", "我的"])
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
        capture("发现", app)
        hero.tap()
        let episode = app.staticTexts["roleplay-episode-heading"]
        let companion = app.navigationBars.matching(NSPredicate(format: "identifier BEGINSWITH %@", "聊聊《")).firstMatch
        let destination = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            episode.exists || companion.exists
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [destination], timeout: 15), .completed)
        XCTAssertTrue(tabs.buttons["发现"].isSelected)

        tabs.buttons["作品"].tap()
        let search = app.textFields["catalog-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 12))
        XCTAssertTrue(app.buttons["world-tidepost"].waitForExistence(timeout: 8))
        search.tap()
        search.typeText("1998")
        XCTAssertTrue(app.buttons["world-cowboy-bebop-tv"].waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["world-tidepost"].exists)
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

        tabs.buttons["角色"].tap()
        XCTAssertTrue(app.navigationBars["角色图鉴"].waitForExistence(timeout: 8))
        guard filterByWork("星际牛仔") else { return }
        let spike = app.buttons["entry-spike"]
        XCTAssertTrue(spike.waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["entry-mio"].exists)
        capture("角色图鉴", app)

        search.tap()
        search.typeText("Bebop")
        XCTAssertTrue(spike.waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["entry-asimov"].exists)
        dismissSearchKeyboard()
        spike.tap()
        let person = app.navigationBars["斯派克"]
        XCTAssertTrue(person.waitForExistence(timeout: 12))

        tabs.buttons["故事"].tap()
        XCTAssertTrue(app.navigationBars["故事书库"].waitForExistence(timeout: 8))
        guard filterByWork("潮汐邮局") else { return }
        let ferry = app.buttons["entry-last-ferry"]
        XCTAssertTrue(ferry.waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["entry-asteroid-blues"].exists)
        capture("故事书库", app)

        search.tap()
        search.typeText("Asteroid")
        let noMatches = app.staticTexts["没找到匹配的章节，试试换个关键词。"]
        XCTAssertTrue(noMatches.waitForExistence(timeout: 8))
        XCTAssertFalse(ferry.exists)
        app.buttons["清除搜索"].tap()
        XCTAssertTrue(ferry.waitForExistence(timeout: 8))
        dismissSearchKeyboard()
        ferry.tap()
        let chapter = app.navigationBars["末班渡船"]
        XCTAssertTrue(chapter.waitForExistence(timeout: 12))

        tabs.buttons["角色"].tap()
        XCTAssertTrue(person.waitForExistence(timeout: 8))
        person.buttons.firstMatch.tap()
        XCTAssertTrue(spike.waitForExistence(timeout: 8))
        XCTAssertEqual(search.value as? String, "Bebop")
        XCTAssertFalse(app.buttons["entry-asimov"].exists)

        tabs.buttons["故事"].tap()
        XCTAssertTrue(chapter.waitForExistence(timeout: 8))
        chapter.buttons.firstMatch.tap()
        XCTAssertTrue(ferry.waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["entry-asteroid-blues"].exists)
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
            app.tabBars.buttons["作品"].tap()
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
        XCTAssertTrue(composer.waitForExistence(timeout: 12))
        XCTAssertEqual(composers.count, 1)
        let question = "阿西莫夫和卡特琳娜在哪儿见买家？带我回那一幕。"
        composer.tap()
        composer.typeText(question)
        app.buttons["发送"].tap()
        let answer = app.descendants(matching: .any)["exploration-latest-answer"].firstMatch
        XCTAssertTrue(answer.waitForExistence(timeout: 180))
        XCTAssertTrue(world.exists, "Submitting from the reading page retains the work")
        capture("从原生作品页直接提问", app)
        app.terminate()
        app.launch()
        openWorld()
        openHistory()
        XCTAssertTrue(app.staticTexts[question].waitForExistence(timeout: 20))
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
        XCTAssertTrue(composer.waitForExistence(timeout: 12))
        XCTAssertEqual(composers.count, 1)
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
        app.tabBars.buttons["作品"].tap()
        XCTAssertTrue(scenePage.waitForExistence(timeout: 12))
        let followup = "他俩到底想卖什么？"
        composer.tap()
        composer.typeText(followup)
        app.buttons["发送"].tap()
        XCTAssertTrue(app.staticTexts[followup].waitForExistence(timeout: 15))
        XCTAssertTrue(answer.waitForExistence(timeout: 180))
        XCTAssertTrue(scenePage.exists, "Submitting a follow-up retains the reading scene")
        capture("从原生场景页直接追问", app)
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
            throw XCTSkip("Requires an isolated two-turn trial and local Mailpit")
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
            (companion.exists ? companion : hero).tap()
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
        let answer = app.descendants(matching: .any)["exploration-latest-answer"].firstMatch
        XCTAssertTrue(answer.waitForExistence(timeout: 90))
        app.terminate()
        openChat()
        XCTAssertTrue(app.staticTexts["主角是谁？"].waitForExistence(timeout: 12))
        ask("最喜欢什么？")
        XCTAssertTrue(app.staticTexts["最喜欢什么？"].waitForExistence(timeout: 12))
        XCTAssertTrue(answer.waitForExistence(timeout: 90))
        let third = "为什么？"
        ask(third)
        XCTAssertTrue(login.waitForExistence(timeout: 12))
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == %@", "登录继续聊"), object: login)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 12), .completed)
        XCTAssertEqual(composer.value as? String, third)
        capture("试聊用完保留问题", app)
        login.tap()
        let email = "trial-" + UUID().uuidString.lowercased().prefix(8) + "@example.invalid"
        try await signIn(app, email: email, mailpit: mailpit)
        let skip = app.buttons["跳过，仅保留在本机"]
        if skip.waitForExistence(timeout: 3) { skip.tap() }
        XCTAssertTrue(app.staticTexts["最喜欢什么？"].waitForExistence(timeout: 15))
        XCTAssertEqual(composer.value as? String, third)
        XCTAssertFalse(app.staticTexts[third].exists)
        XCTAssertFalse(login.exists)
        send.tap()
        XCTAssertTrue(app.staticTexts[third].waitForExistence(timeout: 15))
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
        XCTAssertTrue(app.buttons["episode-companion"].waitForExistence(timeout: 12))
        app.buttons["agent-hero"].tap()
        let confirm = app.buttons["roleplay-confirm"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 10))
        confirm.tap()
        let scene = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "roleplay-scene-")).firstMatch
        reveal(scene, app)
        scene.tap()
        let composer = app.descendants(matching: .any)["roleplay-question"].firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["exploration-login"].exists)
        let prompt = try XCTUnwrap(composer.value as? String)
        XCTAssertFalse(prompt.isEmpty)
        app.buttons["发送"].tap()
        XCTAssertTrue(app.staticTexts[prompt].waitForExistence(timeout: 50))
        XCTAssertFalse(app.buttons["chat-sign-in"].exists)
        capture("游客和角色对话", app)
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
