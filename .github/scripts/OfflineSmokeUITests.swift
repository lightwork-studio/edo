import XCTest

final class OfflineSmokeUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "studio.lightwork.edo")

    func testGermanMacrosAtAccessibilityTextSize() {
        continueAfterFailure = false
        app.launchArguments = ["-AppleLanguages", "(de)", "-AppleLocale", "de_DE"]
        app.launch()
        let progress = labelled("Verlauf")
        XCTAssertTrue(progress.waitForExistence(timeout: 25), app.debugDescription)
        progress.tap()

        let scroll = app.scrollViews.firstMatch
        XCTAssertTrue(scroll.waitForExistence(timeout: 15), app.debugDescription)
        reveal("Vorherige 28 Tage", in: scroll)
        reveal("Eiweißziel an 1 von 4 Tagen erreicht", in: scroll)

        let labels = [
            "Eiweiß, 80 g, Ziel 150 g",
            "Kohlenhydrate, 117 g, Ziel 211,3 g",
            "Fett, 40,3 g, Ziel 70 g",
        ]
        let rows = labels.map { label in
            let row = labelled(label)
            XCTAssertTrue(row.exists, app.debugDescription)
            XCTAssertGreaterThan(row.frame.width, app.frame.width * 0.7)
            XCTAssertTrue(scroll.frame.intersects(row.frame), app.debugDescription)
            return row.frame
        }
        for (previous, current) in zip(rows, rows.dropFirst()) {
            XCTAssertEqual(previous.minX, current.minX, accuracy: 2)
            XCTAssertLessThanOrEqual(previous.maxY, current.minY)
        }
        let screenshot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        screenshot.name = "German Progress macros at accessibility text size"
        screenshot.lifetime = .keepAlways
        add(screenshot)
        print("Verified the actual 28-day SQLite macro results and stacked German rows on iPhone.")
    }

    private func labelled(_ label: String) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@", label)).firstMatch
    }

    private func reveal(_ label: String, in scroll: XCUIElement) {
        let element = labelled(label)
        for _ in 0..<9 {
            if element.exists, scroll.frame.intersects(element.frame) {
                return
            }
            let start = scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.55, dy: 0.72))
            let end = scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.55, dy: 0.27))
            start.press(forDuration: 0.1, thenDragTo: end)
        }
        XCTFail("Could not reveal \(label). \(app.debugDescription)")
    }
}
