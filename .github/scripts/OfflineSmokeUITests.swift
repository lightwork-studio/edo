import XCTest

final class OfflineSmokeUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "studio.lightwork.edo")

    func testPersonalFoodsAndRecipesWithAnOlderStoredName() throws {
        continueAfterFailure = false
        launch(language: "en", locale: "en_US")
        try element("Log", tappable: true).tap()
        let search = try field("Search by food name")
        search.tap()
        search.typeText("apple")
        let querySettles = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value == %@", "apple"),
            object: search
        )
        let queryOutcome = XCTWaiter.wait(for: [querySettles], timeout: 4)
        let observedQuery = search.value as? String ?? ""
        print("Observed complete Search query after fast iOS input: \(String(reflecting: observedQuery))")
        snapshot("Search query immediately after fast typing")
        XCTAssertEqual(queryOutcome, .completed, "The search field retained \(observedQuery)")
        let searchKey = app.keyboards.buttons["Search"]
        if searchKey.exists { searchKey.tap() }
        _ = try element("Your foods and recipes")
        _ = try element("Personal apple sauce, My Foods, 50 kcal, Per 100 g", tappable: true)
        _ = try element("Personal apple bowl, Recipe, 29 kcal, Per portion", tappable: true)
        XCTAssertFalse(app.staticTexts["Some of your foods or recipes couldn’t be searched."].exists)
        snapshot("Personal foods and recipes with a previously accepted SQLite name")
        try element("Recent", tappable: true).tap()
        XCTAssertEqual(search.value as? String, "apple", app.debugDescription)
        try element("Create food", tappable: true).tap()
        try element("Back", tappable: true).tap()
        XCTAssertEqual(try field("Search by food name").value as? String, "apple", app.debugDescription)
        try element("All", tappable: true).tap()
        _ = try element("Personal apple bowl, Recipe, 29 kcal, Per portion", tappable: true)
        let clear = try element("Clear search", tappable: true)
        clear.tap()
        XCTAssertTrue(clear.waitForNonExistence(timeout: 5), app.debugDescription)
        let cleared = try field("Search by food name")
        XCTAssertTrue((cleared.value as? String ?? "") == "" || cleared.value as? String == cleared.placeholderValue)
        print("Verified normal personal results remain searchable after reopening a store with an embedded NUL and a lone surrogate in saved names.")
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
