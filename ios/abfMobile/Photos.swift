import SwiftUI
import PhotosUI
import ImageIO
import UniformTypeIdentifiers

private enum PhotoError: LocalizedError {
    case invalid, tooLarge
    var errorDescription: String? {
        switch self {
        case .invalid: return "无法读取图片，请重新选择。"
        case .tooLarge: return "图片过大，请选择不超过 20 MB 的图片。"
        }
    }
}

struct PhotoPicker: UIViewControllerRepresentable {
    let limit: Int
    let started: () -> Void
    let finished: (Result<[DraftPhoto], Error>) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIViewController(context: Context) -> PHPickerViewController {
        var configuration = PHPickerConfiguration()
        configuration.filter = .images
        configuration.selectionLimit = limit
        configuration.preferredAssetRepresentationMode = .current
        let picker = PHPickerViewController(configuration: configuration)
        picker.delegate = context.coordinator
        return picker
    }
    func updateUIViewController(_ controller: PHPickerViewController, context: Context) {}

    final class Coordinator: NSObject, PHPickerViewControllerDelegate {
        let parent: PhotoPicker
        init(_ parent: PhotoPicker) { self.parent = parent }
        func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
            picker.dismiss(animated: true)
            guard !results.isEmpty else { parent.finished(.success([])); return }
            parent.started()
            Task { @MainActor in
                do {
                    var photos = [DraftPhoto]()
                    for result in results.prefix(parent.limit) {
                        let provider = result.itemProvider
                        let type = provider.registeredTypeIdentifiers.first { UTType($0)?.conforms(to: .image) == true }
                            ?? UTType.image.identifier
                        let data: Data = try await withCheckedThrowingContinuation { continuation in
                            provider.loadFileRepresentation(forTypeIdentifier: type) { url, error in
                                do {
                                    if let error { throw error }
                                    guard let url else { throw PhotoError.invalid }
                                    let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
                                    guard size <= 20 * 1024 * 1024 else { throw PhotoError.tooLarge }
                                    continuation.resume(returning: try Data(contentsOf: url))
                                } catch { continuation.resume(throwing: error) }
                            }
                        }
                        let photo = try await Task.detached(priority: .userInitiated) { try preparePhoto(data) }.value
                        photos.append(photo)
                    }
                    parent.finished(.success(photos))
                } catch { parent.finished(.failure(error)) }
            }
        }
    }
}

private func preparePhoto(_ data: Data) throws -> DraftPhoto {
    guard data.count <= 20 * 1024 * 1024 else { throw PhotoError.tooLarge }
    guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { throw PhotoError.invalid }
    func jpeg(edge: Int, quality: Double) throws -> Data {
        let options: [CFString:Any] = [kCGImageSourceCreateThumbnailFromImageAlways:true,
            kCGImageSourceCreateThumbnailWithTransform:true, kCGImageSourceThumbnailMaxPixelSize:edge]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
              let context = CGContext(data:nil, width:image.width, height:image.height, bitsPerComponent:8,
                  bytesPerRow:0, space:CGColorSpaceCreateDeviceRGB(), bitmapInfo:CGImageAlphaInfo.noneSkipLast.rawValue) else {
            throw PhotoError.invalid
        }
        let rect = CGRect(x:0, y:0, width:image.width, height:image.height)
        context.setFillColor(CGColor(gray:1, alpha:1)); context.fill(rect); context.draw(image, in:rect)
        let encoded = NSMutableData()
        guard let flattened = context.makeImage(),
              let destination = CGImageDestinationCreateWithData(encoded, UTType.jpeg.identifier as CFString, 1, nil) else {
            throw PhotoError.invalid
        }
        CGImageDestinationAddImage(destination, flattened,
            [kCGImageDestinationLossyCompressionQuality:quality] as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { throw PhotoError.invalid }
        return encoded as Data
    }
    let full = try jpeg(edge:2048, quality:0.9)
    let preview = "data:image/jpeg;base64," + (try jpeg(edge:128, quality:0.6)).base64EncodedString()
    guard full.count <= 6 * 1024 * 1024, preview.count <= 16000 else { throw PhotoError.tooLarge }
    return DraftPhoto(data:full, preview:preview)
}

struct SelectedPhoto: Identifiable {
    let id: String
    let data: Data?
    var taskID: String? = nil
}

func photoPreview(_ value: String?) -> Data? {
    guard let value, let comma = value.firstIndex(of: ",") else { return nil }
    return Data(base64Encoded: String(value[value.index(after:comma)...]))
}

struct PhotoViewer: View {
    let photo: SelectedPhoto
    @EnvironmentObject var client: Client
    @Environment(\.dismiss) private var dismiss
    @State private var full: Data?
    @State private var loading = false
    @State private var error = ""
    @State private var zoom: CGFloat = 1
    @GestureState private var magnification: CGFloat = 1
    var body: some View {
        NavigationView {
            VStack {
                if loading { ProgressView("正在加载图片…") }
                if !error.isEmpty { Text(error).font(.footnote).foregroundStyle(.secondary) }
                GeometryReader { size in
                    ScrollView([.horizontal, .vertical]) {
                        if let data = full ?? photo.data, let image = UIImage(data:data) {
                            Image(uiImage:image).resizable().scaledToFit()
                                .frame(width:size.size.width * min(4, max(1, zoom * magnification)))
                                .gesture(MagnificationGesture().updating($magnification) { value, state, _ in state = value }
                                    .onEnded { zoom = min(4, max(1, zoom * $0)) })
                        }
                    }
                }
            }.navigationTitle("图片").navigationBarTitleDisplayMode(.inline)
                .toolbar { Button("完成") { dismiss() } }
        }.navigationViewStyle(.stack)
        .task(id:photo.id) {
            guard let taskID = photo.taskID else { return }
            loading = true
            defer { loading = false }
            do { full = try await client.loadImage(taskID:taskID, imageID:photo.id) }
            catch { if !Task.isCancelled { self.error = "无法加载完整图片，请连接电脑后重试。" } }
        }
    }
}

struct MessagePhotos: View {
    let images: [MessageImage]
    let taskID: String
    @State private var selected: SelectedPhoto?
    var body: some View {
        ScrollView(.horizontal, showsIndicators:false) {
            HStack(spacing:8) {
                ForEach(images) { image in
                    Button { selected = SelectedPhoto(id:image.id, data:photoPreview(image.preview), taskID:taskID) } label: {
                        Group {
                            if let data = photoPreview(image.preview), let preview = UIImage(data:data) {
                                Image(uiImage:preview).resizable().scaledToFill()
                            } else { Image(systemName:"photo").font(.largeTitle) }
                        }.frame(width:100, height:100).clipped().clipShape(RoundedRectangle(cornerRadius:12))
                    }.buttonStyle(.plain).accessibilityLabel("查看图片")
                }
            }
        }.sheet(item:$selected) { PhotoViewer(photo:$0) }
    }
}
