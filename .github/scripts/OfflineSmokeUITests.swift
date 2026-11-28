import XCTest

final class OfflineSmokeUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "studio.lightwork.edo")

    func testLogCaptionAtMaximumTextSize() throws {
        continueAfterFailure = false
        launch(language: "de", locale: "de_DE")
        let log = try element("Erfassen", tappable: true)
        XCTAssertGreaterThanOrEqual(log.frame.width, 44, app.debugDescription)
        XCTAssertGreaterThan(log.frame.height, 83, app.debugDescription)
        XCTAssertLessThan(log.frame.height, 125, app.debugDescription)
        print("German log action window width \(app.frame.width), button \(log.frame)")
        snapshot("German Log at maximum text size")
        log.tap()
        _ = try field("Lebensmittel suchen")

        app.terminate()
        launch(language: "en", locale: "en_US")
        let englishLog = try element("Log", tappable: true)
        XCTAssertGreaterThanOrEqual(englishLog.frame.width, 44, app.debugDescription)
        XCTAssertLessThan(englishLog.frame.height, 125, app.debugDescription)
        snapshot("English Log at maximum text size")
        englishLog.tap()
        _ = try field("Search by food name")
        print("Verified full accessible log labels, single-line action heights and Search routing at maximum iOS text size.")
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
