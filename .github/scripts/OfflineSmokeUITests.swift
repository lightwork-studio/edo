import XCTest

final class OfflineSmokeUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "studio.lightwork.edo")

    func testLanguageWriteFailureCanBeRetriedAndChoiceSurvives() {
        continueAfterFailure = false
        launch()
        tap("Profile")
        tap("Language", startsWith: true)
        tap("Deutsch")
        requireLabel("Couldn’t save the language. Try again.")
        requireLabel("Profile")
        capture("Language write failure stays visible in English")

        tap("Deutsch")
        requireLabel("Profil")
        requireLabel("Sprache", startsWith: true)
        requireLabel("Heute")
        XCTAssertFalse(element("Couldn’t save the language. Try again.").exists)
        app.terminate()

        launch()
        requireLabel("Heute")
        tap("Profil")
        tap("Sprache", startsWith: true)
        tap("English")
        requireLabel("Profile")
        requireLabel("Language", startsWith: true)
        requireLabel("Today")
        capture("English selection after reopening with German persisted")
        print("The iOS release kept the language picker open after the injected write error, and a retry persisted German through relaunch.")
    }

    private func launch() {
        app.launchArguments = ["-AppleLanguages", "(en-GB)", "-AppleLocale", "en_GB"]
        app.launch()
    }

    private func element(_ label: String, startsWith: Bool = false) -> XCUIElement {
        let predicate = NSPredicate(
            format: startsWith ? "label BEGINSWITH[c] %@" : "label ==[c] %@", label
        )
        if startsWith {
            return app.buttons.matching(predicate).firstMatch
        }
        return app.descendants(matching: .any).matching(predicate).firstMatch
    }

    @discardableResult
    private func requireLabel(_ label: String, startsWith: Bool = false) -> XCUIElement {
        let result = element(label, startsWith: startsWith)
        XCTAssertTrue(result.waitForExistence(timeout: 20), app.debugDescription)
        return result
    }

    private func tap(_ label: String, startsWith: Bool = false) {
        let match = requireLabel(label, startsWith: startsWith)
        for _ in 0..<3 where !match.isHittable && app.scrollViews.firstMatch.exists {
            app.scrollViews.firstMatch.swipeUp()
        }
        XCTAssertTrue(match.isHittable, app.debugDescription)
        match.tap()
    }

    private func capture(_ label: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = label
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
