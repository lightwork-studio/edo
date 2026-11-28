import XCTest

final class OfflineSmokeUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "studio.lightwork.edo")

    func testHomeTabCaptionsAtMaximumTextSize() throws {
        continueAfterFailure = false
        launch(language: "de", locale: "de_DE")
        try assertTabs(["Heute", "Essen", "Verlauf", "Profil"])
        let log = try element("Neu", tappable: true)
        XCTAssertGreaterThanOrEqual(log.frame.width, 44, app.debugDescription)
        snapshot("German navigation at maximum text size")
        log.tap()
        _ = try field("Lebensmittel suchen")

        app.terminate()
        launch(language: "en", locale: "en_US")
        try assertTabs(["Today", "Foods", "Progress", "Profile"])
        snapshot("English navigation at maximum text size")
        try element("Log", tappable: true).tap()
        _ = try field("Search by food name")
    }

    private func assertTabs(_ captions: [String]) throws {
        for caption in captions {
            let tab = try element(caption, tappable: true)
            XCTAssertEqual(tab.label, caption)
            XCTAssertGreaterThanOrEqual(tab.frame.width, 44, app.debugDescription)
            XCTAssertGreaterThanOrEqual(tab.frame.height, 44, app.debugDescription)
            XCTAssertLessThan(tab.frame.height, 85, app.debugDescription)
            print("Verified \(caption) at \(tab.frame)")
        }
    }

    private func launch(language: String, locale: String) {
        app.launchArguments = ["-AppleLanguages", "(\(language))", "-AppleLocale", locale]
        app.launch()
    }

    private func field(_ label: String) throws -> XCUIElement {
        let predicate = NSPredicate(format: "placeholderValue == %@ OR label == %@", label, label)
        let input = app.textFields.matching(predicate).firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 20), app.debugDescription)
        return input
    }

    private func snapshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func element(
        _ expected: String, contains: Bool = false, tappable: Bool = false
    ) throws -> XCUIElement {
        let predicate = contains
            ? NSPredicate(format: "label CONTAINS[c] %@", expected)
            : NSPredicate(format: "label == %@ OR identifier == %@", expected, expected)
        let deadline = Date().addingTimeInterval(25)
        repeat {
            let buttons = tappable ? app.buttons.matching(predicate).allElementsBoundByIndex : []
            let descendants = app.descendants(matching: .any).matching(predicate).allElementsBoundByIndex
            for candidate in buttons + descendants where candidate.exists {
                if !tappable || (candidate.isHittable && candidate.isEnabled) {
                    return candidate
                }
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        } while Date() < deadline
        return try XCTUnwrap(nil, "Expected \(expected). Accessibility hierarchy:\n\(app.debugDescription)")
    }
}
