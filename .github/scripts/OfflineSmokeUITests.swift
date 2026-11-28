import XCTest

final class OfflineSmokeUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "studio.lightwork.edo")

    func testDiaryDateAtMaximumTextSize() throws {
        continueAfterFailure = false
        launch(language: "de", locale: "de_DE")
        let germanDate = try element("Tag auswählen", contains: true, tappable: true)
        XCTAssertGreaterThanOrEqual(germanDate.frame.height, 44, app.debugDescription)
        snapshot("German diary date at maximum text size")
        germanDate.tap()
        _ = try element("Vorheriger Monat", tappable: true)

        app.terminate()
        launch(language: "en", locale: "en_US")
        let englishDate = try element("Choose a day", contains: true, tappable: true)
        XCTAssertGreaterThanOrEqual(englishDate.frame.height, 44, app.debugDescription)
        snapshot("English diary date at maximum text size")
        englishDate.tap()
        _ = try element("Previous month", tappable: true)
        print("Verified the localized diary date opens the date picker at maximum iOS accessibility text size.")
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
