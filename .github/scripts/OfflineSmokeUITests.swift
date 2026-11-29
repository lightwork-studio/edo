import XCTest

final class OfflineSmokeUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "studio.lightwork.edo")

    func testGermanMacrosAtAccessibilityTextSize() {
        continueAfterFailure = false
        app.launchArguments = ["-AppleLanguages", "(de)", "-AppleLocale", "de_DE"]
        XCUIDevice.shared.orientation = .portrait
        defer { XCUIDevice.shared.orientation = .portrait }
        app.launch()
        let progress = labelled("Verlauf")
        XCTAssertTrue(progress.waitForExistence(timeout: 25), app.debugDescription)
        progress.tap()

        verifyGermanMacros(layout: "portrait", stacked: true)
        XCUIDevice.shared.orientation = .landscapeLeft
        let landscape = NSPredicate { _, _ in self.app.frame.width > self.app.frame.height }
        let rotated = XCTNSPredicateExpectation(predicate: landscape, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [rotated], timeout: 12), .completed, app.debugDescription)
        let scroll = app.scrollViews.firstMatch
        XCTAssertTrue(scroll.waitForExistence(timeout: 15), app.debugDescription)
        for _ in 0..<5 { scroll.swipeDown() }
        let cardContentWidth = scroll.frame.width - 64
        let threeColumnWidth: CGFloat = 690
        verifyGermanMacros(layout: "landscape", stacked: cardContentWidth < threeColumnWidth)
        print("Verified the actual 28-day SQLite macro results at large accessibility text in portrait and landscape.")
    }

    private func verifyGermanMacros(layout: String, stacked: Bool) {
        let scroll = app.scrollViews.firstMatch
        XCTAssertTrue(scroll.waitForExistence(timeout: 15), app.debugDescription)
        reveal("Vorherige 28 Tage", in: scroll)

        let labels = [
            "Eiweiß, 80 g, Ziel 150 g",
            "Kohlenhydrate, 117 g, Ziel 211,3 g",
            "Fett, 40,3 g, Ziel 70 g",
        ]
        reveal(labels[0], in: scroll)
        let rows = labels.map { label in
            if stacked { reveal(label, in: scroll) }
            let row = labelled(label)
            XCTAssertTrue(row.exists, app.debugDescription)
            XCTAssertTrue(scroll.frame.intersects(row.frame), app.debugDescription)
            return row.frame
        }
        if stacked {
            for row in rows { XCTAssertGreaterThan(row.width, scroll.frame.width * 0.65) }
            for (previous, current) in zip(rows, rows.dropFirst()) {
                XCTAssertEqual(previous.minX, current.minX, accuracy: 2)
            }
        } else {
            for row in rows { XCTAssertLessThan(row.width, scroll.frame.width * 0.4) }
            for (previous, current) in zip(rows, rows.dropFirst()) {
                XCTAssertEqual(previous.minY, current.minY, accuracy: 2)
                XCTAssertLessThanOrEqual(previous.maxX, current.minX + 2)
            }
        }
        print("Progress \(layout): app width \(app.frame.width), safe scroll width \(scroll.frame.width), macro frames \(rows)")
        let screenshot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        screenshot.name = "German Progress macros at accessibility text size, \(layout)"
        screenshot.lifetime = .keepAlways
        add(screenshot)
        reveal("Eiweißziel an 1 von 4 Tagen erreicht", in: scroll)
    }

    private func labelled(_ label: String) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@", label)).firstMatch
    }

    private func reveal(_ label: String, in scroll: XCUIElement) {
        let element = labelled(label)
        for _ in 0..<16 {
            if element.exists, scroll.frame.intersects(element.frame) {
                return
            }
            let start = scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.55, dy: 0.70))
            let end = scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.55, dy: 0.42))
            start.press(forDuration: 0.1, thenDragTo: end)
        }
        XCTFail("Could not reveal \(label). \(app.debugDescription)")
    }
}
