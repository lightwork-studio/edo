import XCTest

final class OfflineSmokeUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "studio.lightwork.edo")

    func testReviewAmountSheetApprovalAndOfflineUndo() {
        continueAfterFailure = false
        launch(language: "en", locale: "en_US")
        tapExact("Foods")
        tapButton("Log")
        tapButton("Quick kcal")
        enter("60", into: field("Energy in kilocalories"))
        tapButton("Add to diary")
        _ = requireButton("Quick kcal, 60 kcal")

        tapButton("Log")
        requireText("Your day with this")
        requireText("1,852 kcal left after")
        requireText("Protein, Unavailable / 150 g")
        tapButton("Check estimated amount for Wholemeal bread, 75.5 g")
        requireText("Check amount")
        capture("English native amount sheet")
        let sheetTitle = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@", "Check amount")).firstMatch
        let back = app.buttons.matching(NSPredicate(format: "label == %@", "Back"))
            .allElementsBoundByIndex.first(where: { $0.isHittable })
        XCTAssertNotNil(back, app.debugDescription)
        back?.tap()
        let sheetClosed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: sheetTitle)
        XCTAssertEqual(XCTWaiter.wait(for: [sheetClosed], timeout: 15), .completed, app.debugDescription)
        _ = requireButton("Log 2 items · 238 kcal")
        tapButton("Back")
        _ = requireButton("Quick kcal, 60 kcal")
        XCTAssertFalse(button("Banana raw, 100 g, 79 kcal").exists)

        app.terminate()
        launch(language: "de", locale: "de_DE")
        _ = requireButton("Quick kcal, 60 kcal")
        reviewGermanAmount()
        requireSavedGermanMeal()
        tapButton("Geprüfte Mahlzeit rückgängig machen")
        _ = requireButton("Quick kcal, 60 kcal")
        XCTAssertFalse(button("Banane roh, 100 g, 79 kcal").exists)
        XCTAssertFalse(button("Vollkornbrot, 125,5 g, 264 kcal").exists)
        capture("Undo preserved the unrelated meal")

        reviewGermanAmount()
        app.terminate()
        launch(language: "de", locale: "de_DE")
        requireSavedGermanMeal()
        capture("Two captured BLS values and the original Quick kcal after reopen")
        print("The German decimal edit and the two logged BLS portions survived an offline relaunch.")
    }

    private func reviewGermanAmount() {
        tapButton("Neu")
        requireText("Mahlzeit prüfen")
        requireText("etwas Vollkornbrot")
        tapButton("Geschätzte Menge prüfen für Vollkornbrot, 75,5 g")
        requireText("Menge prüfen")
        let amount = field("Menge ändern für Vollkornbrot")
        replaceAmount("0", in: amount)
        tapButton("Änderungen speichern")
        requireText("Gib eine positive Menge in Gramm ein.")
        replaceAmount("125,5", in: amount)
        capture("German decimal amount editor at accessibility text size")
        tapButton("Änderungen speichern")
        _ = requireButton("Menge ändern für Vollkornbrot, 125,5 g")
        _ = requireButton("2 Zutaten eintragen · 343 kcal")
        capture("German review before explicit approval")
        tapButton("2 Zutaten eintragen · 343 kcal")
    }

    private func requireSavedGermanMeal() {
        _ = requireButton("Banane roh, 100 g, 79 kcal")
        _ = requireButton("Vollkornbrot, 125,5 g, 264 kcal")
        _ = requireButton("Quick kcal, 60 kcal")
    }

    private func launch(language: String, locale: String) {
        app.launchArguments = ["-AppleLanguages", "(\(language))", "-AppleLocale", locale]
        app.launch()
    }

    private func requireText(_ label: String) {
        let match = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS[c] %@", label)).firstMatch
        XCTAssertTrue(match.waitForExistence(timeout: 20), app.debugDescription)
    }

    private func tapExact(_ label: String) {
        let match = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label ==[c] %@", label)).firstMatch
        XCTAssertTrue(match.waitForExistence(timeout: 20), app.debugDescription)
        XCTAssertTrue(match.isHittable, app.debugDescription)
        match.tap()
    }

    private func button(_ label: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH[c] %@", label)).firstMatch
    }

    @discardableResult
    private func requireButton(_ label: String) -> XCUIElement {
        let match = button(label)
        XCTAssertTrue(match.waitForExistence(timeout: 20), app.debugDescription)
        return match
    }

    private func tapButton(_ label: String) {
        let match = requireButton(label)
        for _ in 0..<3 where !match.isHittable && app.scrollViews.firstMatch.exists {
            app.scrollViews.firstMatch.swipeUp()
        }
        XCTAssertTrue(match.isHittable, app.debugDescription)
        match.tap()
    }

    private func field(_ label: String) -> XCUIElement {
        let match = app.textFields.matching(NSPredicate(format: "label ==[c] %@", label)).firstMatch
        XCTAssertTrue(match.waitForExistence(timeout: 20), app.debugDescription)
        return match
    }

    private func replaceAmount(_ amount: String, in field: XCUIElement) {
        field.tap()
        let previous = field.value as? String ?? ""
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: previous.count))
        enter(amount, into: field, focus: false)
    }

    private func enter(_ value: String, into field: XCUIElement, focus: Bool = true) {
        if focus { field.tap() }
        var typed = ""
        for character in value {
            let text = String(character)
            let key = app.keyboards.keys[text]
            if key.exists && key.isHittable { key.tap() } else { field.typeText(text) }
            typed += text
            let match = XCTNSPredicateExpectation(
                predicate: NSPredicate(format: "value ==[c] %@", typed), object: field
            )
            XCTAssertEqual(XCTWaiter.wait(for: [match], timeout: 12), .completed, app.debugDescription)
        }
    }

    private func capture(_ label: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = label
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
