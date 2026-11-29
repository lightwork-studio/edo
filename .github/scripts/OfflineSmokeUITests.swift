import XCTest

final class OfflineSmokeUITests: XCTestCase {
    func testGermanCameraReasonAndManualFallback() {
        let app = XCUIApplication()
        app.launchArguments += ["-AppleLanguages", "(de)", "-AppleLocale", "de_DE"]
        app.launch()

        let scan = app.buttons["Barcode scannen"].firstMatch
        XCTAssertTrue(scan.waitForExistence(timeout: 30), app.debugDescription)
        scan.tap()

        let text = "Edo verwendet die Kamera, um Barcodes auf Lebensmitteln zu scannen."
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let systemPrompt = springboard.alerts.containing(.staticText, identifier: text).firstMatch
        let appPrompt = app.alerts.containing(.staticText, identifier: text).firstMatch
        let prompt = systemPrompt.waitForExistence(timeout: 12) ? systemPrompt : appPrompt
        XCTAssertTrue(prompt.waitForExistence(timeout: 8), springboard.alerts.debugDescription)

        let proof = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        proof.name = "German iOS camera permission reason"
        proof.lifetime = .keepAlways
        add(proof)

        let negativeLabels = ["Nicht erlauben", "Don’t Allow", "Don't Allow"]
        let denied = prompt.buttons.matching(NSPredicate(format: "label IN %@", negativeLabels)).firstMatch
        XCTAssertTrue(denied.exists, prompt.debugDescription)
        denied.tap()

        let fallback = app.staticTexts["Kein Kamerazugriff. Gib den Barcode unten ein."].firstMatch
        XCTAssertTrue(fallback.waitForExistence(timeout: 18), app.debugDescription)
        XCTAssertTrue(app.textFields["Barcode eingeben"].firstMatch.exists, app.debugDescription)
    }
}
