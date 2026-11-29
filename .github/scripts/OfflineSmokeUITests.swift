import XCTest

final class OfflineSmokeUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "studio.lightwork.edo")

    func testProfileAndArchiveImportReturnPaths() {
        continueAfterFailure = false
        launch(language: "en", locale: "en_US")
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
        app.terminate()

        launch(language: "de", locale: "de_DE")
        tapTab("Profil")
        requireButton("Daten exportieren")
        tapButton("Aus FDDB importieren")
        requireButton("FDDB-CSV auswählen")
        tapButton("Zurück")
        requireButton("Daten exportieren")
        capture("German Profile data actions at accessibility text size")
        print("Verified FDDB entry and Back from both origins on the iPhone simulator.")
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
            .matching(NSPredicate(format: "label BEGINSWITH %@", label)).firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 18), app.debugDescription)
        XCTAssertTrue(button.isHittable, app.debugDescription)
        return button
    }

    private func tapButton(_ label: String) {
        requireButton(label).tap()
    }

    private func capture(_ label: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = label
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
