import CoreGraphics
import XCTest

final class OfflineSmokeUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "studio.lightwork.edo")

    func testRecipeSwipeCancelSaveAndReopen() throws {
        continueAfterFailure = false
        launch(language: "en", locale: "en_US")
        try openRecipe(foods: "Foods", recipes: "Recipes", editor: "Edit recipe")
        XCTAssertTrue(app.staticTexts["132 kcal total"].waitForExistence(timeout: 15))

        try swipeName("Beans")
        try visible(app.buttons["Delete Beans"])
        try visible(app.buttons["Hide delete for Beans"])
        capture("English recipe with Delete revealed")
        app.buttons["Hide delete for Beans"].tap()
        try visible(app.buttons["Remove Beans"])
        XCTAssertFalse(app.buttons["Delete Beans"].exists)

        try swipeName("Beans")
        try visible(app.buttons["Delete Beans"])
        app.buttons["Back"].tap()
        try openRecipeCard(editor: "Edit recipe")
        XCTAssertTrue(app.staticTexts["132 kcal total"].waitForExistence(timeout: 15))

        try swipeName("Beans")
        try visible(app.buttons["Delete Beans"])
        app.buttons["Delete Beans"].tap()
        XCTAssertTrue(app.staticTexts["84 kcal total"].waitForExistence(timeout: 15))
        app.buttons["Save recipe"].tap()
        XCTAssertTrue(recipeCard.waitForExistence(timeout: 15), app.debugDescription)
        app.terminate()

        launch(language: "de", locale: "de_DE")
        try openRecipe(foods: "Essen", recipes: "Rezepte", editor: "Rezept bearbeiten")
        XCTAssertTrue(app.staticTexts["84 kcal gesamt"].waitForExistence(timeout: 15))
        XCTAssertFalse(app.staticTexts["Beans"].exists)
        try swipeName("Tomato sauce")
        try visible(app.buttons["Tomato sauce löschen"])
        try visible(app.buttons["Löschen für Tomato sauce ausblenden"])
        XCTAssertTrue(app.staticTexts["Tomato sauce"].firstMatch.exists)
        capture("German multi-unit ingredient with Delete and Cancel")
        app.buttons["Löschen für Tomato sauce ausblenden"].tap()
        XCTAssertFalse(app.buttons["Tomato sauce löschen"].exists)
        try visible(app.buttons["Tomato sauce entfernen"].firstMatch)
        print("Verified reveal, Cancel, Back, saved deletion, and German reopen at accessibility text size.")
    }

    private var recipeCard: XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Recipe reorder fixture")).firstMatch
    }

    private func launch(language: String, locale: String) {
        app.launchArguments = ["-AppleLanguages", "(\(language))", "-AppleLocale", locale]
        app.launch()
    }

    private func openRecipe(foods: String, recipes: String, editor: String) throws {
        let foodTab = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", foods)).firstMatch
        XCTAssertTrue(foodTab.waitForExistence(timeout: 30), app.debugDescription)
        foodTab.tap()
        let recipeTab = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", recipes)).firstMatch
        XCTAssertTrue(recipeTab.waitForExistence(timeout: 15), app.debugDescription)
        recipeTab.tap()
        try openRecipeCard(editor: editor)
    }

    private func openRecipeCard(editor: String) throws {
        XCTAssertTrue(recipeCard.waitForExistence(timeout: 15), app.debugDescription)
        try visible(recipeCard)
        recipeCard.tap()
        XCTAssertTrue(app.staticTexts[editor].waitForExistence(timeout: 15), app.debugDescription)
    }

    private func visible(_ target: XCUIElement) throws {
        if target.exists && target.isHittable { return }
        let scrollView = try XCTUnwrap(app.scrollViews.allElementsBoundByIndex.max {
            $0.frame.height < $1.frame.height
        }, app.debugDescription)
        for _ in 0..<5 where !target.exists || !target.isHittable {
            scrollView.swipeUp()
        }
        XCTAssertTrue(target.isHittable, app.debugDescription)
    }

    private func swipeName(_ label: String) throws {
        let name = app.staticTexts[label].firstMatch
        try visible(name)
        let frame = app.frame
        let x = name.frame.maxX - 5
        let y = name.frame.midY
        let origin = app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0))
        let start = origin.withOffset(CGVector(dx: x - frame.minX, dy: y - frame.minY))
        let end = origin.withOffset(CGVector(dx: max(3, x - frame.minX - 65), dy: y - frame.minY))
        start.press(forDuration: 0.12, thenDragTo: end)
    }

    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
