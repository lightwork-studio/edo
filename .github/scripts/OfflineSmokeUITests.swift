import XCTest

final class OfflineSmokeUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "studio.lightwork.edo")

    func testComparesSearchTraitsAndNativeEvents() throws {
        continueAfterFailure = false
        launch(language: "en", locale: "en_US")
        try element("Log", tappable: true).tap()

        for (probe, variant) in [
            "original", "default return key", "default autocorrect",
            "no maximum length", "editor traits", "native-only editor traits", "native-only search traits",
        ].enumerated() {
            try element("Probe \(probe)", tappable: true).tap()
            let value = batchInput(variant, field: try field("Search by food name"))
            let events = try eventTrace()
            XCTAssertTrue(events.contains("change "), events)
            print("EDO_SEARCH_TRACE \(variant) value=\(String(reflecting: value)) events=\(events)")
        }

        try element("Probe 0", tappable: true).tap()
        let search = try field("Search by food name")
        search.tap()
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 10), app.debugDescription)
        for letter in "apple" {
            let key = keyboard.keys.matching(
                NSPredicate(format: "label ==[c] %@", String(letter))
            ).firstMatch
            XCTAssertTrue(key.waitForExistence(timeout: 8), app.debugDescription)
            key.tap()
        }
        let physicalKeys = search.value as? String ?? ""
        print("EDO_SEARCH_TRACE software keyboard taps value=\(String(reflecting: physicalKeys)) events=\(try eventTrace())")

        try element("Probe 4", tappable: true).tap()
        try element("Probe 0", tappable: true).tap()
        try element("Recent", tappable: true).tap()
        let recent = batchInput("Search Recent", field: try field("Search by food name"))
        print("EDO_SEARCH_TRACE Search Recent value=\(String(reflecting: recent)) events=\(try eventTrace())")

        try element("Back", tappable: true).tap()
        try element("Log", tappable: true).tap()
        try element("Create food", tappable: true).tap()
        let editor = batchInput("Food editor", field: try field("Name"))
        print("EDO_SEARCH_TRACE independent food editor value=\(String(reflecting: editor))")
        try element("Close food editor", tappable: true).tap()
        try element("Back", tappable: true).tap()
        try element("Foods", tappable: true).tap()
        let library = batchInput("Foods library", field: try field("Search your foods"))
        print("EDO_SEARCH_TRACE independent Foods library value=\(String(reflecting: library))")
    }

    private func eventTrace() throws -> String {
        try element("Read trace", tappable: true).tap()
        return try element("Event trace: ", contains: true).label
    }

    private func batchInput(_ label: String, field: XCUIElement) -> String {
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10), app.debugDescription)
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
