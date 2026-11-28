import CoreGraphics
import XCTest

final class OfflineSmokeUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "studio.lightwork.edo")

    func testEnglishPinnedSummary() throws {
        try exercise(
            language: "en", locale: "en_US", expanded: "kcal over",
            beginning: "960 kcal eaten, 800 kcal target, 160 kcal over",
            detail: "Carbs 80 g eaten, 12.5 g target, 67.5 g over",
            datePicker: "Choose a day", previousMonth: "Previous month", cancel: "Cancel"
        )
    }

    func testGermanPinnedSummary() throws {
        try exercise(
            language: "de", locale: "de_DE", expanded: "kcal darüber",
            beginning: "960 kcal gegessen, 800 kcal Ziel, 160 kcal darüber",
            detail: "Kohlenhydrate 80 g gegessen, 12,5 g Ziel, 67,5 g darüber",
            datePicker: "Tag auswählen", previousMonth: "Vorheriger Monat", cancel: "Abbrechen"
        )
    }

    private func exercise(
        language: String, locale: String, expanded: String, beginning: String, detail: String,
        datePicker: String, previousMonth: String, cancel: String
    ) throws {
        continueAfterFailure = false
        app.launchArguments = ["-AppleLanguages", "(\(language))", "-AppleLocale", locale]
        app.launch()

        let fullRings = app.staticTexts[expanded].firstMatch
        XCTAssertTrue(fullRings.waitForExistence(timeout: 25), app.debugDescription)
        let predicate = NSPredicate(format: "label BEGINSWITH %@", beginning)
        let summary = app.descendants(matching: .any).matching(predicate).firstMatch
        XCTAssertFalse(summary.exists)
        let viewport = try XCTUnwrap(
            app.scrollViews.allElementsBoundByIndex.max { $0.frame.height < $1.frame.height },
            app.debugDescription
        )
        for _ in 0..<4 where !summary.exists {
            viewport.swipeUp()
        }
        XCTAssertTrue(summary.waitForExistence(timeout: 12), app.debugDescription)
        XCTAssertTrue(summary.label.contains(detail), summary.label)
        XCTAssertGreaterThanOrEqual(viewport.frame.minY + 1, summary.frame.maxY, app.debugDescription)

        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = "Pinned Today at larger text size – \(language)"
        attachment.lifetime = .keepAlways
        add(attachment)

        summary.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(summary.exists, app.debugDescription)
        let calendar = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", datePicker)).firstMatch
        XCTAssertTrue(calendar.isHittable, app.debugDescription)
        calendar.tap()
        XCTAssertTrue(app.buttons[previousMonth].waitForExistence(timeout: 12), app.debugDescription)
        app.buttons[cancel].tap()
        XCTAssertTrue(summary.waitForExistence(timeout: 12), app.debugDescription)

        for _ in 0..<6 where summary.exists || !fullRings.isHittable {
            viewport.swipeDown()
        }
        XCTAssertTrue(fullRings.isHittable, app.debugDescription)
        XCTAssertFalse(summary.exists)
        print("Verified \(locale) pinned Today, separate meal viewport, calories and macros, calendar and expanded rings.")
    }
}
