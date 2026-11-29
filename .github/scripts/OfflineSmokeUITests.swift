import XCTest

final class OfflineSmokeUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "studio.lightwork.edo")

    func testComparesColdSearchInputAcrossLaunches() throws {
        continueAfterFailure = false
        for (probe, variant) in [
            (0, "original first"),
            (7, "reserved clear space"),
            (1, "default return key"),
            (6, "native-only original traits"),
            (7, "reserved clear space repeat"),
            (0, "original repeat"),
        ] {
            launch(language: "en", locale: "en_US")
            try element("Log", tappable: true).tap()
            try element("Probe \(probe)", tappable: true).tap()
            let value = batchInput(variant, field: try field("Search by food name"))
            let events = try eventTrace()
            XCTAssertTrue(events.contains("change "), events)
            print("EDO_COLD_SEARCH_TRACE \(variant) value=\(String(reflecting: value)) events=\(events)")
            app.terminate()
        }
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
