import XCTest

final class OfflineSmokeUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "studio.lightwork.edo")

    func testDiaryMacroSymbolsAtMaximumTextSize() throws {
        continueAfterFailure = false
        launch(language: "en", locale: "en_US")
        _ = try element("Protein")
        XCTAssertFalse(app.staticTexts["P"].exists)
        snapshot("English protein ring at maximum text size")

        let timeline = try XCTUnwrap(app.scrollViews.allElementsBoundByIndex.first { $0.frame.height > 300 })
        timeline.coordinate(withNormalizedOffset: CGVector(dx: 0.55, dy: 0.73))
            .press(forDuration: 0.08, thenDragTo: timeline.coordinate(withNormalizedOffset: CGVector(dx: 0.55, dy: 0.18)))
        _ = try element("Fat")
        snapshot("English macro ring row after scrolling")

        app.terminate()
        launch(language: "de", locale: "de_DE")
        _ = try element("Eiweiß")
        XCTAssertFalse(app.staticTexts["E"].exists)
        snapshot("German protein ring at maximum text size")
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
