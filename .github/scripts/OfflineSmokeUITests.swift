import XCTest

final class OfflineSmokeUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "studio.lightwork.edo")

    func testComparesTypingInSearchAndTheFoodEditor() throws {
        continueAfterFailure = false
        launch(language: "en", locale: "en_US")
        try element("Log", tappable: true).tap()
        let search = try field("Search by food name")
        XCTAssertEqual(batchInput("Search", field: search), "apple", app.debugDescription)
        snapshot("Search query immediately after fast typing")

        if let clear = try? element("Clear search", tappable: true) {
            clear.tap()
            XCTAssertTrue(clear.waitForNonExistence(timeout: 5), app.debugDescription)
        }
        search.tap()
        var expected = ""
        for letter in "apple" {
            search.typeText(String(letter))
            expected.append(letter)
            XCTAssertTrue(entered(expected, in: search), app.debugDescription)
        }
        print("Observed Search query after separate keys: \(String(reflecting: search.value as? String ?? ""))")
        let searchKey = app.keyboards.buttons["Search"]
        if searchKey.exists { searchKey.tap() }

        try element("Recent", tappable: true).tap()
        XCTAssertEqual(search.value as? String, "apple", app.debugDescription)
        try element("Quick kcal", tappable: true).tap()
        _ = try field("Energy in kilocalories")
        try element("Back", tappable: true).tap()
        XCTAssertEqual(try field("Search by food name").value as? String, "apple", app.debugDescription)
        try element("Create food", tappable: true).tap()
        _ = batchInput("Food editor", field: try field("Name"))
        snapshot("Food editor control after fast typing")
        try element("Close food editor", tappable: true).tap()
        let reopened = try field("Search by food name")
        XCTAssertEqual(reopened.value as? String, "apple", app.debugDescription)
        try element("All", tappable: true).tap()
        _ = try element("Your foods and recipes")
        _ = try element("Personal apple sauce, My Foods, 50 kcal, Per 100 g", tappable: true)
        _ = try element("Personal apple bowl, Recipe, 29 kcal, Per portion", tappable: true)
        XCTAssertFalse(app.staticTexts["Some of your foods or recipes couldn’t be searched."].exists)
        snapshot("Personal foods and recipes with a previously accepted SQLite name")
        let clear = try element("Clear search", tappable: true)
        clear.tap()
        XCTAssertTrue(clear.waitForNonExistence(timeout: 5), app.debugDescription)
        let cleared = try field("Search by food name")
        XCTAssertTrue((cleared.value as? String ?? "") == "" || cleared.value as? String == cleared.placeholderValue)
    }

    private func batchInput(_ label: String, field: XCUIElement) -> String {
        field.tap()
        field.typeText("apple")
        _ = entered("apple", in: field)
        let observed = field.value as? String ?? ""
        print("Observed \(label) query from one typing action: \(String(reflecting: observed))")
        return observed
    }

    private func entered(_ expected: String, in field: XCUIElement) -> Bool {
        let expectation = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value == %@", expected),
            object: field
        )
        return XCTWaiter.wait(for: [expectation], timeout: 4) == .completed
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
