import XCTest

final class OfflineSmokeUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "studio.lightwork.edo")

    func testGermanBlsCompleteWords() {
        startInGerman()
        let search = app.textFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 20), app.debugDescription)
        search.tap()
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 10), app.debugDescription)
        for character in ["a", "p", "f", "e", "l"] {
            let normal = keyboard.keys[character]
            let capital = keyboard.keys[character.uppercased()]
            if normal.exists && normal.isHittable {
                normal.tap()
            } else if capital.exists && capital.isHittable {
                capital.tap()
            } else {
                search.typeText(character)
            }
        }
        let entered = NSPredicate { _, _ in (search.value as? String)?.lowercased() == "apfel" }
        XCTAssertEqual(
            XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: entered, object: nil)], timeout: 8),
            .completed,
            app.debugDescription
        )
        let go = keyboard.buttons.matching(NSPredicate(format: "label IN %@", ["Suchen", "Search"])).firstMatch
        if go.exists && go.isHittable {
            go.tap()
        } else {
            search.typeText("\n")
        }
        let bls = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", ", BLS 4.0,")).firstMatch
        XCTAssertTrue(bls.waitForExistence(timeout: 20), app.debugDescription)
        XCTAssertTrue(bls.label.hasPrefix("Apfel roh, BLS 4.0,"), bls.label)
        print("The first bundled result for German Apfel was \(bls.label).")
        capture("BLS complete word ranking")
    }

    func testGermanAddFoodAtAccessibilitySize() {
        startInGerman()
        let heading = app.staticTexts.matching(identifier: "Lebensmittel hinzufügen").firstMatch
        XCTAssertTrue(heading.waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertGreaterThan(heading.frame.width, 190, app.debugDescription)
        let recipeTab = labelled("Rezepte")
        XCTAssertTrue(recipeTab.waitForExistence(timeout: 15), app.debugDescription)
        recipeTab.tap()
        let recipe = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Fixture Apfel Bowl, Rezept,")).firstMatch
        XCTAssertTrue(recipe.waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertTrue(recipe.isHittable, app.debugDescription)
        capture("German Add Food title and recipe at Accessibility Large")
        recipe.tap()
        XCTAssertTrue(labelled("Fixture Apfel Bowl").waitForExistence(timeout: 15), app.debugDescription)
        labelled("Zurück").tap()
        XCTAssertTrue(recipe.waitForExistence(timeout: 15), app.debugDescription)
        labelled("Meine Lebensmittel").tap()
        let custom = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Fixture Apfel Yogurt, Meine Lebensmittel,")).firstMatch
        XCTAssertTrue(custom.waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertTrue(custom.isHittable, app.debugDescription)
        print("Accessibility Large German heading occupied \(heading.frame.width) points. Recipe and My Foods opened within the same search.")
        capture("German My Foods at Accessibility Large")
    }

    private func startInGerman() {
        continueAfterFailure = false
        app.launchArguments = ["-AppleLanguages", "(de)", "-AppleLocale", "de_DE"]
        XCUIDevice.shared.orientation = .portrait
        app.launch()
        let log = app.buttons.matching(NSPredicate(format: "label IN %@", ["Erfassen", "Neu"])).firstMatch
        XCTAssertTrue(log.waitForExistence(timeout: 25), app.debugDescription)
        log.tap()
    }

    private func labelled(_ label: String) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@", label)).firstMatch
    }

    private func capture(_ name: String) {
        let screenshot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        screenshot.name = name
        screenshot.lifetime = .keepAlways
        add(screenshot)
    }
}
