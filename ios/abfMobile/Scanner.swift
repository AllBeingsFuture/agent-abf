@preconcurrency import AVFoundation
import SwiftUI

struct Scanner: UIViewControllerRepresentable {
    var result: (String?) -> Void

    func makeUIViewController(context: Context) -> Camera { Camera(result) }
    func updateUIViewController(_ controller: Camera, context: Context) {}
    static func dismantleUIViewController(_ controller: Camera, coordinator: ()) { controller.stop() }

    final class Camera: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
        private let capture = AVCaptureSession()
        private let queue = DispatchQueue(label: "abf.camera")
        private var preview: AVCaptureVideoPreviewLayer?
        private var callback: ((String?) -> Void)?
        init(_ callback: @escaping (String?) -> Void) {
            self.callback = callback
            super.init(nibName: nil, bundle: nil)
        }
        required init?(coder: NSCoder) { nil }

        override func viewDidLoad() {
            super.viewDidLoad()
            Task {
                guard await AVCaptureDevice.requestAccess(for: .video), callback != nil,
                      let camera = AVCaptureDevice.default(for: .video),
                      let input = try? AVCaptureDeviceInput(device: camera), capture.canAddInput(input)
                else { finish(nil); return }
                capture.addInput(input)
                let output = AVCaptureMetadataOutput()
                guard capture.canAddOutput(output) else { finish(nil); return }
                capture.addOutput(output)
                output.setMetadataObjectsDelegate(self, queue: .main)
                guard output.availableMetadataObjectTypes.contains(.qr) else { finish(nil); return }
                output.metadataObjectTypes = [.qr]
                let layer = AVCaptureVideoPreviewLayer(session: capture)
                layer.videoGravity = .resizeAspectFill
                layer.frame = view.bounds
                view.layer.addSublayer(layer)
                preview = layer
                queue.async { [capture] in capture.startRunning() }
            }
        }
        override func viewDidLayoutSubviews() { super.viewDidLayoutSubviews(); preview?.frame = view.bounds }
        func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput metadataObjects: [AVMetadataObject], from connection: AVCaptureConnection) {
            if let text = (metadataObjects.first as? AVMetadataMachineReadableCodeObject)?.stringValue { finish(text) }
        }
        private func finish(_ value: String?) {
            let callback = self.callback
            stop()
            callback?(value)
        }
        func stop() {
            callback = nil
            queue.async { [capture] in if capture.isRunning { capture.stopRunning() } }
        }
    }
}
