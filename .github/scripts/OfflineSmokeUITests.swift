import Foundation
import XCTest

final class OfflineSmokeUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "studio.lightwork.edo")
    private let https = URL(string: "https://127.0.0.1:39873")!
    private let timeout: TimeInterval = 20

    func testUsesBundledThenPinnedBLSAcrossFailedUpdateAndOfflineReopen() {
        continueAfterFailure = false
        XCTAssertEqual(request("/health")?.status, 200)
        launch()
        tapButton("Log")
        waitForFixture("First transfer was interrupted") { state in
            (state["received"] as? Int ?? 0) > 0
        }
        search("banan")
        tapButton("Banana raw")
        tapButton("Add 100 g · 79 kcal")
        requireButton("Banana raw, 100 g, 79 kcal")
        capture("Bundled BLS meal after interrupted download")

        app.terminate()
        XCTAssertEqual(request("/fixture-allow-retry", method: "POST")?.status, 200)
        launch()
        requireButton("Banana raw, 100 g, 79 kcal")
        tapButton("Log")
        waitForFixture("The pinned SQLite bytes were committed to the simulator cache") { state in
            state["completed"] as? Bool == true && state["installed"] as? Bool == true
        }

        app.terminate()
        XCTAssertEqual(request("/fixture-disconnect", method: "POST")?.status, 200)
        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline && request("/health") != nil {
            Thread.sleep(forTimeInterval: 0.2)
        }
        XCTAssertNil(request("/health"), "The fixture server must be unreachable")

        launch()
        requireButton("Banana raw, 100 g, 79 kcal")
        tapButton("Log")
        search("fix")
        requireButton("Fixture pinned banana")
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label BEGINSWITH[c] %@", "Fixture newer banana")).firstMatch.exists)
        capture("Pinned result after cold reopen with the fixture origin offline")
        tapButton("Fixture pinned banana")
        tapButton("Add 100 g · 81 kcal")
        requireButton("Fixture pinned banana, 100 g, 81 kcal")
        requireButton("Banana raw, 100 g, 79 kcal")
        capture("Immutable offline food and independently retained historical meal")
        print("iOS Release verified the 79 kcal bundled and 81 kcal pinned catalog portions after cold reopen without origin connectivity.")
    }

    private func launch() {
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
    }

    private func search(_ query: String) {
        let field = app.textFields.matching(NSPredicate(format: "label == %@", "Search foods by name")).firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: timeout), app.debugDescription)
        field.tap()
        var entered = ""
        for character in query {
            let letter = String(character)
            let key = app.keyboards.keys[letter]
            if key.exists && key.isHittable {
                key.tap()
            } else {
                field.typeText(letter)
            }
            entered += letter
            let match = XCTNSPredicateExpectation(
                predicate: NSPredicate(format: "value ==[c] %@", entered), object: field
            )
            XCTAssertEqual(XCTWaiter.wait(for: [match], timeout: 10), .completed, app.debugDescription)
        }
    }

    @discardableResult
    private func requireButton(_ label: String) -> XCUIElement {
        let button = app.buttons
            .matching(NSPredicate(format: "label BEGINSWITH[c] %@", label)).firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: timeout), app.debugDescription)
        return button
    }

    private func tapButton(_ label: String) {
        let button = requireButton(label)
        for _ in 0..<3 where !button.isHittable && app.scrollViews.firstMatch.exists {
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

    private func waitForFixture(_ reason: String, _ condition: ([String: Any]) -> Bool) {
        let deadline = Date().addingTimeInterval(timeout)
        var lastStatus = "(no fixture response)"
        while Date() < deadline {
            if let response = request("/fixture-status"),
               let state = try? JSONSerialization.jsonObject(with: response.data) as? [String: Any] {
                lastStatus = String(decoding: response.data, as: UTF8.self)
                if condition(state) { return }
            }
            Thread.sleep(forTimeInterval: 0.3)
        }
        XCTFail("\(reason). Last fixture status \(lastStatus)")
    }

    private func request(_ path: String, method: String = "GET") -> (status: Int, data: Data)? {
        var req = URLRequest(
            url: URL(string: path, relativeTo: https)!,
            cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 12
        )
        req.httpMethod = method
        let taskFinished = XCTestExpectation(description: "Local fixture request finished")
        var result: (Int, Data)?
        URLSession.shared.dataTask(with: req) { data, response, error in
            if let data, let response = response as? HTTPURLResponse {
                result = (response.statusCode, data)
            }
            if let error { print("Fixture request failed: \(error.localizedDescription)") }
            taskFinished.fulfill()
        }.resume()
        guard XCTWaiter.wait(for: [taskFinished], timeout: 13) == .completed else { return nil }
        return result
    }
}
