import XCTest

final class ReadingTests: XCTestCase {
    @MainActor
    func testPublishedReadingJourney() throws {
        let app = XCUIApplication()
        if let site = ProcessInfo.processInfo.environment["FOLIO_SITE_URL"] {
            app.launchEnvironment["FOLIO_SITE_URL"] = site
        }
        app.launch()
        let world = app.buttons["world-tidepost"]
        XCTAssertTrue(world.waitForExistence(timeout: 20), "需要可访问的已发布作品接口")
        capture("发现", app)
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
    func testSceneExplorationEntry() {
        let app = XCUIApplication()
        if let site = ProcessInfo.processInfo.environment["FOLIO_SITE_URL"] {
            app.launchEnvironment["FOLIO_SITE_URL"] = site
        }
        app.launch()
        let world = app.buttons["world-cowboy-bebop-tv"]
        reveal(world, app)
        world.tap()
        let worldExplore = app.buttons["exploration-entry"]
        reveal(worldExplore, app)
        worldExplore.tap()
        let title = app.navigationBars["探索星际牛仔"]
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
        XCTAssertTrue(app.staticTexts["exploration-login"].waitForExistence(timeout: 8) ||
            app.textViews["exploration-question"].exists || app.textFields["exploration-question"].exists)
        capture("从场景进入探索", app)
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
        let guest = app.staticTexts["exploration-login"]
        XCTAssertTrue(guest.waitForExistence(timeout: 12), "Use a fresh simulator for a new reader")
        app.buttons["邮箱验证码登录"].tap()
        let email = "folio-ios-" + UUID().uuidString.lowercased().prefix(8) + "@example.invalid"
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
        app.buttons["确认"].tap()

        let composers = app.descendants(matching: .any).matching(identifier: "exploration-question")
        let composer = composers.firstMatch
        guard composer.waitForExistence(timeout: 25) else {
            XCTFail("The reader signed in but the exploration composer did not appear")
            return
        }
        let world = app.navigationBars["星际牛仔"]
        app.navigationBars["探索星际牛仔"].buttons.firstMatch.tap()
        XCTAssertTrue(world.waitForExistence(timeout: 12))
        XCTAssertTrue(composer.waitForExistence(timeout: 12))
        XCTAssertEqual(composers.count, 1)
        let question = "Where do Asimov and Katerina meet the buyer? Include the scene reference."
        composer.tap()
        composer.typeText(question)
        app.buttons["提问"].tap()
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
        let scene = app.buttons["exploration-card-scene"].firstMatch
        XCTAssertTrue(scene.waitForExistence(timeout: 15))
        reveal(scene, app)
        scene.tap()
        let scenePage = app.navigationBars["两人走进酒吧"]
        XCTAssertTrue(scenePage.waitForExistence(timeout: 15))
        XCTAssertTrue(composer.waitForExistence(timeout: 12))
        XCTAssertEqual(composers.count, 1)
        capture("原生证据卡跳转", app)
        let followup = "What are Asimov and Katerina trying to sell in this scene?"
        composer.tap()
        composer.typeText(followup)
        app.buttons["提问"].tap()
        XCTAssertTrue(app.staticTexts[followup].waitForExistence(timeout: 15))
        XCTAssertTrue(answer.waitForExistence(timeout: 180))
        XCTAssertTrue(scenePage.exists, "Submitting a follow-up retains the reading scene")
        capture("从原生场景页直接追问", app)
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
