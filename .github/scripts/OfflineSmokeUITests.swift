import XCTest

final class OfflineSmokeUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "studio.lightwork.edo")
    private let longName = "Long recipe drag fixture"
    private let shortName = "Recipe reorder fixture"

    func testStationaryHoldAndDeliberateReorderInSameDiary() {
        continueAfterFailure = false
        launch()
        openRecipe(longName)
        let expected = (1...14).map { String(format: "Ingredient %02d", $0) }
        let held = stationaryCandidate()
        let initialValue = held.value as? String
        let initialPosition = held.frame.midY
        capture("Long recipe before stationary edge hold")
        held.press(forDuration: 1.45)
        XCTAssertTrue(held.isHittable, app.debugDescription)
        XCTAssertEqual(held.value as? String, initialValue, app.debugDescription)
        XCTAssertEqual(held.frame.midY, initialPosition, accuracy: 3)
        capture("Long recipe after stationary edge hold")
        tapButton("Save recipe")

        app.terminate()
        launch()
        openRecipe(longName)
        let observed = scanAllLongIngredients()
        XCTAssertEqual(observed, expected)
        tapButton("Back")

        openRecipe(shortName)
        XCTAssertEqual(amounts(), ["125.5", "100", "50"])
        let matches = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label BEGINSWITH %@", "Reorder Tomato sauce"))
        let first = matches.firstMatch
        let second = matches.element(boundBy: 1)
        let scroll = app.scrollViews.firstMatch
        for _ in 0..<3 where !first.isHittable || !second.isHittable {
            moveScroll(scroll, from: 0.75, to: 0.55)
        }
        XCTAssertTrue(first.isHittable && second.isHittable, app.debugDescription)
        let start = first.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let end = second.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.86))
        start.press(forDuration: 0.15, thenDragTo: end)
        let updated = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            self.amounts() == ["100", "50", "125.5"]
        }, object: app)
        XCTAssertEqual(XCTWaiter.wait(for: [updated], timeout: 12), .completed, app.debugDescription)
        capture("Deliberate drag moved the first sauce below the second")
        tapButton("Save recipe")

        app.terminate()
        launch()
        openRecipe(shortName)
        XCTAssertEqual(amounts(), ["100", "50", "125.5"])
        requireText("132 kcal total")
        capture("Reopened recipe preserved both equal-name ingredients and amounts")
        print("The stationary hold kept all 14 ingredient positions, and deliberate short-list reorder persisted.")
    }

    private func launch() {
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
    }

    private func openRecipe(_ name: String) {
        let foodTab = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label ==[c] %@", "Foods")).allElementsBoundByIndex.last
        XCTAssertNotNil(foodTab, app.debugDescription)
        foodTab?.tap()
        let recipeTab = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label ==[c] %@", "Recipes")).firstMatch
        XCTAssertTrue(recipeTab.waitForExistence(timeout: 20), app.debugDescription)
        recipeTab.tap()
        tapButton(name)
        requireText("Edit recipe")
    }

    private func stationaryCandidate() -> XCUIElement {
        let scroll = app.scrollViews.firstMatch
        for _ in 0..<12 {
            let nearby = longHandles().first(where: {
                let distance = scroll.frame.maxY - $0.frame.midY
                return $0.isHittable && (18...45).contains(distance)
            })
            if let nearby { return nearby }
            moveScroll(scroll, from: 0.62, to: 0.575)
        }
        XCTFail("No fully hittable ingredient handle near the lower scroll boundary")
        return longHandles()[0]
    }

    private func scanAllLongIngredients() -> [String] {
        let scroll = app.scrollViews.firstMatch
        var ordered: [String] = []
        for _ in 0..<12 {
            let visible = longHandles().filter { $0.isHittable && scroll.frame.contains($0.frame.origin) }
                .sorted { $0.frame.minY < $1.frame.minY }
            for handle in visible {
                let name = String(handle.label.dropFirst("Reorder ".count).prefix("Ingredient 00".count))
                if !ordered.contains(name) { ordered.append(name) }
            }
            if ordered.count == 14 { break }
            moveScroll(scroll, from: 0.80, to: 0.28)
        }
        return ordered
    }

    private func longHandles() -> [XCUIElement] {
        app.descendants(matching: .any).matching(
            NSPredicate(format: "label BEGINSWITH %@", "Reorder Ingredient ")
        ).allElementsBoundByIndex
    }

    private func moveScroll(_ scroll: XCUIElement, from: CGFloat, to: CGFloat) {
        let source = scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.82, dy: from))
        let end = scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.82, dy: to))
        source.press(forDuration: 0.03, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.05)
    }

    private func amounts() -> [String] {
        app.textFields.matching(NSPredicate(format: "label CONTAINS[c] %@", "amount ("))
            .allElementsBoundByIndex.map { $0.value as? String ?? "" }
    }

    private func requireText(_ label: String) {
        let text = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS[c] %@", label)).firstMatch
        XCTAssertTrue(text.waitForExistence(timeout: 20), app.debugDescription)
    }

    private func tapButton(_ label: String) {
        let button = app.buttons.matching(NSPredicate(format: "label BEGINSWITH[c] %@", label)).firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 20), app.debugDescription)
        for _ in 0..<4 where !button.isHittable && app.scrollViews.firstMatch.exists {
            app.scrollViews.firstMatch.swipeUp()
        }
        XCTAssertTrue(button.isHittable, app.debugDescription)
        button.tap()
    }

    private func capture(_ label: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = label
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
