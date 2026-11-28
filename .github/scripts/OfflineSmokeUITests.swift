import XCTest

final class OfflineSmokeUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "studio.lightwork.edo")

    func testWeightSheetKeyboardCancellationAndPersistence() throws {
        continueAfterFailure = false
        launch(language: "en", locale: "en_US")
        try element("Progress", tappable: true).tap()
        _ = try element("78.4 kg", contains: true)
        try element("Add weight", tappable: true).tap()
        try element("Save weight", tappable: true).tap()
        _ = try element("Enter a positive weight in kilograms.")
        try element("Decrease weight", tappable: true).tap()
        let amount = try field("Weight in kilograms")
        XCTAssertEqual(amount.value as? String, "78.3")
        _ = try element("7-day average after saving", contains: true)
        snapshot("Draft weight and valid projected average")
        try element("Close weight entry", tappable: true).tap()
        _ = try element("78.4 kg", contains: true)

        try element("Add weight", tappable: true).tap()
        let input = try field("Weight in kilograms")
        input.tap()
        try type("77.5", in: input)
        XCTAssertTrue(app.keyboards.firstMatch.exists, app.debugDescription)
        snapshot("Weight sheet with actual decimal keyboard")
        let done = app.keyboards.buttons["Done"].firstMatch
        if done.exists && done.isHittable {
            done.tap()
        }
        try element("Save 77.5 kg", tappable: true).tap()
        _ = try element("Weight saved for", contains: true)
        _ = try element("77.5 kg", contains: true)

        app.terminate()
        launch(language: "de", locale: "de_DE")
        try element("Fortschritt", tappable: true).tap()
        _ = try element("77,5 kg", contains: true)
        try element("Gewicht erfassen", tappable: true).tap()
        try element("Gewicht erhöhen", tappable: true).tap()
        _ = try element("77,6 kg speichern", tappable: true)
        snapshot("German weight sheet after relaunch")
        try element("Gewichtseingabe schließen", tappable: true).tap()
        _ = try element("77,5 kg", contains: true)
        print("Verified real iOS decimal keyboard, validation, cancellation, saved weight and German relaunch.")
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
