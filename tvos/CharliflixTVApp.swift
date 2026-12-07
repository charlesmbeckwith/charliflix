import SwiftUI

@main
struct CharliflixTVApp: App {
    @StateObject private var bootstrap = TVBootstrap()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            Group {
                if let model = bootstrap.model {
                    TVRootView(model: model)
                } else {
                    VStack(spacing: 28) {
                        Label("Charliflix", systemImage: "tv").font(.largeTitle.bold())
                        Text("Saved sign-in could not be opened.").font(.title2)
                        Text("Secure storage is temporarily unavailable. Try again before signing in.")
                            .foregroundStyle(.secondary)
                        Button("Try again") { bootstrap.load() }
                    }
                    .padding(60)
                }
            }
            .preferredColorScheme(.dark)
            .tint(TVStyle.teal)
            .onChange(of: scenePhase) { _, phase in
                if phase == .background { bootstrap.model?.playback.backgrounded() }
            }
        }
    }
}

@MainActor
final class TVBootstrap: ObservableObject {
    @Published private(set) var model: TVAppModel?

    init() { load() }

    func load() {
        do {
            var smoke = false
            var homePreview = false
            #if DEBUG
            homePreview = ProcessInfo.processInfo.arguments.contains("--tvos-ui-smoke-home")
            smoke = homePreview || ProcessInfo.processInfo.arguments.contains("--tvos-ui-smoke")
            #endif
            let storage: TVPersistence = smoke ? MemoryTVPersistence() : SecureTVPersistence()
            let api = try CharliflixAPI(persistence: storage)
            model = TVAppModel(api: api, isSmokeMode: smoke, isHomePreview: homePreview)
        } catch { model = nil }
    }
}
