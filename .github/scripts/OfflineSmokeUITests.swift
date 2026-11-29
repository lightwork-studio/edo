import XCTest

final class OfflineSmokeUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "studio.lightwork.edo")
    private let foodName = "Cup fruit juice"

    func testSavedReferenceAndDiaryPortionRemainIndependent() {
        continueAfterFailure = false
        launch(language: "en", locale: "en_US")
        tapTab("Foods")
        buttonStartingWith("Add Cup fruit juice to favorites").tap()
        buttonStartingWith("Favorites").tap()
        requireFavoriteReference(quantity: "250.5 ml", source: "My Foods")
        capture("Favorites with the English saved serving")

        buttonStartingWith("Log").tap()
        search("cup", fieldLabel: "Search foods by name")
        let englishResult = buttonStartingWith("Cup fruit juice, My Foods, 103 kcal, 250.5 ml")
        capture("Add Food with the English saved serving")
        englishResult.tap()
        buttonStartingWith("Add 100 ml · 41 kcal").tap()
        requireDiaryPortion(total: "41 kcal so far")
        app.terminate()

        launch(language: "de", locale: "de_DE")
        requireDiaryPortion(total: "bisher 41 kcal")
        tapTab("Essen")
        buttonStartingWith("Favoriten").tap()
        requireFavoriteReference(quantity: "250,5 ml", source: "Meine Lebensmittel")
        capture("Favorites with the German saved serving")

        buttonStartingWith("Neu").tap()
        search("cup", fieldLabel: "Lebensmittel nach Name suchen")
        _ = buttonStartingWith("Cup fruit juice, Meine Lebensmittel, 103 kcal, 250,5 ml")
        capture("Add Food with the German saved serving")
        print("Favorite and Search showed 250.5 ml in English and 250,5 ml in German at 103 kcal.")
        print("The independent 100 ml at 41 kcal remained in the same diary through an offline relaunch.")
    }

    private func launch(language: String, locale: String) {
        app.launchArguments = ["-AppleLanguages", "(\(language))", "-AppleLocale", locale]
        app.launch()
    }

    private func tapTab(_ label: String) {
        let tab = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@", label)).firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 25), app.debugDescription)
        XCTAssertTrue(tab.isHittable, app.debugDescription)
        tab.tap()
    }

    private func buttonStartingWith(_ label: String) -> XCUIElement {
        let button = app.buttons
            .matching(NSPredicate(format: "label BEGINSWITH[c] %@", label)).firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 20), app.debugDescription)
        for _ in 0..<3 where !button.isHittable {
            app.scrollViews.firstMatch.swipeUp()
        }
        XCTAssertTrue(button.isHittable, app.debugDescription)
        return button
    }

    private func search(_ query: String, fieldLabel: String) {
        let field = app.textFields.matching(NSPredicate(format: "label == %@", fieldLabel)).firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 20), app.debugDescription)
        field.tap()
        var entered = ""
        for character in query {
            let letter = String(character)
            let softwareKey = app.keyboards.keys[letter]
            if softwareKey.exists && softwareKey.isHittable {
                softwareKey.tap()
            } else {
                field.typeText(letter)
            }
            entered += letter
            let expected = NSPredicate(format: "value ==[c] %@", entered)
            let received = XCTNSPredicateExpectation(predicate: expected, object: field)
            XCTAssertEqual(XCTWaiter.wait(for: [received], timeout: 4), .completed, app.debugDescription)
        }
    }

    private func requireFavoriteReference(quantity: String, source: String) {
        let row = app.buttons.matching(NSPredicate(
            format: "label CONTAINS[c] %@ AND label CONTAINS[c] %@ AND label CONTAINS[c] %@ AND label CONTAINS[c] %@",
            foodName, quantity, source, "103 kcal"
        )).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20), app.debugDescription)
        XCTAssertTrue(row.isHittable, app.debugDescription)
    }

    private func requireDiaryPortion(total: String) {
        let headline = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS[c] %@", total)).firstMatch
        XCTAssertTrue(headline.waitForExistence(timeout: 20), app.debugDescription)
        let row = app.buttons.matching(NSPredicate(
            format: "label CONTAINS[c] %@ AND label CONTAINS[c] %@ AND label CONTAINS[c] %@",
            foodName, "100 ml", "41 kcal"
        )).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20), app.debugDescription)
    }

    private func capture(_ label: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = label
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
