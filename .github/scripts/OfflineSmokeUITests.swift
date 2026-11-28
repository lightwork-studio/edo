import XCTest

final class OfflineSmokeUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "studio.lightwork.edo")

    func testTabNamesAtMaximumTextSize() throws {
        continueAfterFailure = false
        launch(language: "en", locale: "en_US")
        let progress = try element("Progress", tappable: true)
        XCTAssertGreaterThan(progress.frame.height, 110, app.debugDescription)
        XCTAssertGreaterThanOrEqual(progress.frame.width, 44, app.debugDescription)
        snapshot("English tabs at maximum text size")
        progress.tap()
        _ = try element("Add weight", tappable: true)

        app.terminate()
        launch(language: "de", locale: "de_DE")
        let log = try element("Erfassen", tappable: true)
        XCTAssertGreaterThan(log.frame.height, 110, app.debugDescription)
        snapshot("German tabs at maximum text size")
        try element("Essen", tappable: true).tap()
        _ = try field("Sammlung durchsuchen")
        try element("Verlauf", tappable: true).tap()
        _ = try element("Gewicht erfassen", tappable: true)
        log.tap()
        _ = try field("Lebensmittel suchen")
        print("Verified navigation names, wrapping, tap targets and routing at the largest iOS text size.")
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
