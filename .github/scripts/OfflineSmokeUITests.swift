import XCTest

final class OfflineSmokeUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "studio.lightwork.edo")

    func testUndoesOnlyTheLatestEntryWithoutRemoteCatalogs() {
        continueAfterFailure = false
        launch()
        addCalories("180")
        XCTAssertTrue(button("Quick kcal, 180 kcal").exists)
        addCalories("250")
        XCTAssertTrue(button("Quick kcal, 250 kcal").exists)
        let undo = button("Undo")
        XCTAssertTrue(undo.isHittable, app.debugDescription)
        snapshot("Today with Undo")
        undo.tap()
        XCTAssertTrue(app.staticTexts["Entry removed"].waitForExistence(timeout: 10), app.debugDescription)
        XCTAssertTrue(button("Quick kcal, 180 kcal").exists)
        XCTAssertFalse(app.buttons["Quick kcal, 250 kcal"].exists)

        app.terminate()
        launch()
        XCTAssertTrue(button("Quick kcal, 180 kcal").exists)
        XCTAssertFalse(app.buttons["Quick kcal, 250 kcal"].exists)
        XCTAssertFalse(app.buttons["Undo"].exists)
        snapshot("Only the earlier entry remains after reopening")
    }

    private func addCalories(_ value: String) {
        button("Log").tap()
        button("Quick kcal").tap()
        let energy = field("Energy in kilocalories")
        XCTAssertFalse(button("Add to diary").isEnabled)
        enter(value, in: energy)
        let add = button("Add to diary")
        XCTAssertTrue(add.isHittable, app.debugDescription)
        add.tap()
    }

    private func launch() {
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
    }

    private func button(_ label: String) -> XCUIElement {
        let button = app.buttons.matching(NSPredicate(format: "label == %@", label)).firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 20), app.debugDescription)
        return button
    }

    private func field(_ label: String) -> XCUIElement {
        let input = app.textFields.matching(NSPredicate(format: "label == %@", label)).firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 20), app.debugDescription)
        return input
    }

    private func enter(_ text: String, in input: XCUIElement) {
        input.tap()
        var expected = ""
        for digit in text {
            input.typeText(String(digit))
            expected.append(digit)
            XCTAssertEqual(input.value as? String, expected, app.debugDescription)
        }
    }

    private func snapshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
