import XCTest

final class OfflineSmokeUITests: XCTestCase {
  private let app = XCUIApplication()

  private func expectText(_ label: String, timeout: TimeInterval = 25) {
    XCTAssertTrue(app.staticTexts[label].waitForExistence(timeout: timeout), label)
  }

  private func tap(_ label: String) {
    let button = app.buttons[label]
    XCTAssertTrue(button.waitForExistence(timeout: 25), label)
    button.tap()
  }

  private func expectCounts(received: Int, released: Int) {
    expectText("Received \(received) · Released \(released) · Camera files 0")
  }

  private func attach(_ name: String) {
    let result = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    result.name = name
    result.lifetime = .keepAlways
    add(result)
  }

  private func openCamera() {
    tap("Request camera")
    expectText("Camera ready")
  }

  func testRetainsOnlyTheActiveNativeImageAndNeverWritesACameraFile() {
    continueAfterFailure = false
    app.launch()
    expectText("No photo staged")
    expectCounts(received: 0, released: 0)

    openCamera()
    tap("Take photo")
    expectText("Native photo 200 × 200")
    expectText("Decoded photo visible")
    expectCounts(received: 1, released: 0)
    attach("native-simulator-picture-ref")
    tap("Simulate upload failure")
    expectText("Simulated upload failed")
    tap("Retry simulated upload")
    expectText("Simulated review ready")
    expectText("Decoded photo visible")
    expectCounts(received: 1, released: 0)
    XCUIDevice.shared.press(.home)
    let application = app
    let backgrounded = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
      application.state == .runningBackground || application.state == .runningBackgroundSuspended
    }, object: nil)
    wait(for: [backgrounded], timeout: 8)
    app.activate()
    expectText("Photo canceled on background")
    expectCounts(received: 1, released: 1)
    XCTAssertFalse(app.staticTexts["Decoded photo visible"].exists)

    openCamera()
    tap("Take photo with delayed delivery")
    expectText("Native photo callback held")
    expectCounts(received: 2, released: 1)
    tap("Cancel photo")
    expectText("Photo canceled")
    tap("Deliver delayed photo")
    expectCounts(received: 2, released: 2)
    XCTAssertFalse(app.staticTexts["Decoded photo visible"].exists)
    attach("late-native-frame-released")

    app.terminate()
    app.launch()
    expectText("No photo staged")
    expectCounts(received: 0, released: 0)
    print("iOS released both native PictureRefs and observed no Camera files through relaunch.")
  }
}
