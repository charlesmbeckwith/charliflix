import AVKit
import SwiftUI

/// The system player supplies Siri Remote transport, captions and audio tracks.
/// Both presentations use PlaybackStore.player; neither teardown pauses it.
struct TVNativePlayer: UIViewControllerRepresentable {
    @ObservedObject var playback: PlaybackStore
    var fullscreen: Bool

    func makeCoordinator() -> Coordinator { Coordinator(playback: playback) }

    func makeUIViewController(context: Context) -> AVPlayerViewController {
        let controller = AVPlayerViewController()
        controller.player = playback.player
        controller.delegate = context.coordinator
        controller.showsPlaybackControls = fullscreen
        controller.videoGravity = playback.videoGravity
        controller.allowsPictureInPicturePlayback = fullscreen
        controller.view.backgroundColor = .black
        return controller
    }

    func updateUIViewController(_ controller: AVPlayerViewController, context: Context) {
        controller.player = playback.player
        controller.videoGravity = playback.videoGravity
        controller.showsPlaybackControls = fullscreen
    }

    static func dismantleUIViewController(_ controller: AVPlayerViewController, coordinator: Coordinator) {
        controller.delegate = nil
        controller.player = nil
    }

    @MainActor
    final class Coordinator: NSObject, AVPlayerViewControllerDelegate {
        private let playback: PlaybackStore
        init(playback: PlaybackStore) { self.playback = playback }

        nonisolated func playerViewControllerShouldDismiss(_ playerViewController: AVPlayerViewController) -> Bool {
            // Returning false prevents AVKit's default pause/dismissal. The
            // main actor then captures intent and dismisses the SwiftUI cover.
            Task { @MainActor [weak self] in self?.playback.leaveFullscreen() }
            return false
        }
        nonisolated func playerViewControllerWillBeginDismissalTransition(_ playerViewController: AVPlayerViewController) {
            Task { @MainActor [weak self] in self?.playback.leaveFullscreen() }
        }
        nonisolated func playerViewControllerDidEndDismissalTransition(_ playerViewController: AVPlayerViewController) {
            Task { @MainActor [weak self] in self?.playback.finishPresentationTransition() }
        }
        nonisolated func playerViewControllerDidStartPictureInPicture(_ playerViewController: AVPlayerViewController) {
            Task { @MainActor [weak self] in self?.playback.setPictureInPicture(true) }
        }
        nonisolated func playerViewControllerDidStopPictureInPicture(_ playerViewController: AVPlayerViewController) {
            Task { @MainActor [weak self] in self?.playback.setPictureInPicture(false) }
        }
        nonisolated func playerViewController(_ playerViewController: AVPlayerViewController,
                                  restoreUserInterfaceForPictureInPictureStopWithCompletionHandler completionHandler: @escaping (Bool) -> Void) {
            Task { @MainActor [weak self] in
                guard let self else { completionHandler(false); return }
                self.playback.enterFullscreen()
                completionHandler(true)
            }
        }
    }
}

struct TVFullscreenPlayer: View {
    @ObservedObject var playback: PlaybackStore

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            TVNativePlayer(playback: playback, fullscreen: true).ignoresSafeArea()
            if playback.phase == .loading {
                VStack(spacing: 20) {
                    ProgressView().scaleEffect(1.6)
                    Text("Tuning in to \(playback.channel?.name ?? "your channel")…").font(.title3)
                    Text("Some archive recordings take longer to open.")
                        .font(.callout).foregroundStyle(.secondary)
                    Button("Back to channels") { playback.leaveFullscreen() }
                }
                .padding(40).background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 24))
            }
            if case .failed(let reason) = playback.phase {
                VStack(spacing: 24) {
                    Image(systemName: "exclamationmark.circle").font(.system(size: 48))
                    Text("We couldn’t tune in.").font(.title)
                    Text(reason).font(.callout).multilineTextAlignment(.center).frame(maxWidth: 760)
                    HStack(spacing: 28) {
                        Button("Try again") { playback.retry() }
                        Button("Back to channels") { playback.leaveFullscreen() }
                    }
                }
                .padding(48).background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 24))
            }
        }
        .onExitCommand { playback.leaveFullscreen() }
        .onAppear { playback.finishPresentationTransition() }
        .accessibilityIdentifier("tvos.player")
    }
}
