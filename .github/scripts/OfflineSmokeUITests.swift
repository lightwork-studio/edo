import XCTest

final class OfflineSmokeUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "studio.lightwork.edo")

    func testCombinedTodayAndProfileRoutesWithOneDiary() {
        continueAfterFailure = false
        launch(language: "en", locale: "en_US")
        tapButton("Log")
        let search = app.textFields.matching(NSPredicate(format: "label == %@", "Search foods by name")).firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 20), app.debugDescription)
        enter("bananennektar", into: search)
        tapButton("Banana nectar")
        tapButton("Add 100 g · 52 kcal")
        requireText("52 kcal so far")

        let saveMeal = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Save meal at")).firstMatch
        XCTAssertTrue(saveMeal.waitForExistence(timeout: 18), app.debugDescription)
        for _ in 0..<3 where !saveMeal.isHittable {
            app.scrollViews.firstMatch.swipeUp()
        }
        XCTAssertTrue(saveMeal.isHittable, app.debugDescription)
        saveMeal.tap()
        let name = app.textFields.matching(NSPredicate(format: "label == %@", "Meal name")).firstMatch
        XCTAssertTrue(name.waitForExistence(timeout: 20), app.debugDescription)
        enter("morning", into: name)
        tapButton("Save meal")
        requireText("Meal saved to My Foods")
        tapButton("Repeat a meal")
        tapButton("Log morning")
        requireText("104 kcal so far")
        let recent = app.buttons.matching(NSPredicate(format: "label == %@", "Banana nectar")).firstMatch
        XCTAssertTrue(recent.waitForExistence(timeout: 20), app.debugDescription)
        XCTAssertTrue(recent.isHittable, app.debugDescription)
        recent.tap()
        requireButton("Add 100 g · 52 kcal")
        tapButton("Back")
        requireText("104 kcal so far")
        capture("Today after repeat and recent portion review")

        tapTab("Profile")
        tapButton("Import from FDDB")
        requireButton("Choose FDDB CSV")
        tapButton("Back")
        requireButton("Export data")

        tapButton("Export data")
        requireButton("Share diary archive")
        tapButton("Import from FDDB")
        requireButton("Choose FDDB CSV")
        tapButton("Back")
        requireButton("Share diary archive")
        tapButton("Back")
        requireButton("Export data")
        capture("English Profile data actions")
        tapTab("Today")
        requireText("104 kcal so far")
        app.terminate()

        launch(language: "de", locale: "de_DE")
        requireText("bisher 104 kcal")
        tapButton("Mahlzeit wiederholen")
        requireButton("morning erfassen")
        tapButton("Zurück")
        requireText("bisher 104 kcal")
        tapTab("Profil")
        requireButton("Daten exportieren")
        tapButton("Aus FDDB importieren")
        requireButton("FDDB-CSV auswählen")
        tapButton("Zurück")
        requireButton("Daten exportieren")
        capture("German Profile data actions at accessibility text size")
        tapTab("Verlauf")
        requireText("Fortschritt")
        let diaryFiles = app.buttons
            .matching(NSPredicate(format: "label == %@", "Tagebuchdateien")).firstMatch
        for _ in 0..<4 where !diaryFiles.isHittable {
            app.scrollViews.firstMatch.swipeUp()
        }
        XCTAssertTrue(diaryFiles.isHittable, app.debugDescription)
        diaryFiles.tap()
        requireButton("Tagebucharchiv teilen")
        tapButton("Aus FDDB importieren")
        requireButton("FDDB-CSV auswählen")
        tapButton("Zurück")
        requireButton("Tagebucharchiv teilen")
        tapButton("Zurück")
        requireText("Fortschritt")
        capture("Progress after returning from Diary files and FDDB")
        tapTab("Heute")
        requireText("bisher 104 kcal")
        print("Verified the combined Today and Profile routes and the same reopened diary on the iPhone simulator.")
    }

    private func launch(language: String, locale: String) {
        app.launchArguments = ["-AppleLanguages", "(\(language))", "-AppleLocale", locale]
        app.launch()
    }

    private func tapTab(_ label: String) {
        let tab = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@", label)).firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 25), app.debugDescription)
        tab.tap()
    }

    @discardableResult
    private func requireButton(_ label: String) -> XCUIElement {
        let button = app.buttons
            .matching(NSPredicate(format: "label BEGINSWITH[c] %@", label)).firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 18), app.debugDescription)
        XCTAssertTrue(button.isHittable, app.debugDescription)
        return button
    }

    private func tapButton(_ label: String) {
        requireButton(label).tap()
    }

    private func enter(_ text: String, into field: XCUIElement) {
        field.tap()
        var entered = ""
        for character in text {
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

    private func requireText(_ text: String) {
        let visible = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS[c] %@", text)).firstMatch
        XCTAssertTrue(visible.waitForExistence(timeout: 20), app.debugDescription)
    }

    private func capture(_ label: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = label
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
