import XCTest

final class OfflineSmokeUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "studio.lightwork.edo")

    func testOfflinePackagedFoodSearchBarcodeAndReopen() throws {
        continueAfterFailure = false
        launch(language: "en", locale: "en_US")
        _ = try element("Nothing logged yet")
        try element("Log", tappable: true).tap()
        let english = try field("Search by food name")
        english.tap()
        try type("carrot juice", in: english)
        _ = try element("Carrot juice, Open Food Facts", contains: true, tappable: true)
        snapshot("Cached name lookup")

        try element("Scan barcode", tappable: true).tap()
        let digits = try field("Product barcode")
        digits.tap()
        try type("034000470693", in: digits)
        try element("Find product", tappable: true).tap()
        _ = try element("Saved on this device")
        snapshot("Cached manual barcode")
        try element("Carrot juice", contains: true, tappable: true).tap()
        try element("Add to diary", tappable: true).tap()
        try verifySavedMeal()

        app.terminate()
        app.launch()
        try verifySavedMeal()
        snapshot("Saved cached food after restart")

        app.terminate()
        launch(language: "de", locale: "de_DE")
        try element("Erfassen", tappable: true).tap()
        let german = try field("Lebensmittel suchen")
        german.tap()
        try type("mohrensaft", in: german)
        _ = try element("Carrot juice, Mitwirkende von Open Food Facts", contains: true, tappable: true)
        snapshot("Cached German alias lookup after restart")
        print("Verified cached Open Food Facts name and barcode lookup, diary save and German alias after reopening without reseeding.")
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

    private func type(_ query: String, in input: XCUIElement) throws {
        var typed = ""
        for character in query {
            input.typeText(String(character))
            typed.append(character)
            let deadline = Date().addingTimeInterval(20)
            var observed = input.value as? String
            while observed != typed && Date() < deadline {
                RunLoop.current.run(until: Date().addingTimeInterval(0.25))
                observed = input.value as? String
            }
            XCTAssertEqual(observed, typed, app.debugDescription)
        }
    }

    private func verifySavedMeal() throws {
        _ = try element("Carrot juice", contains: true)
        _ = try element("100 ml", contains: true)
        _ = try element("41 kcal", contains: true)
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
