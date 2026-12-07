import SwiftUI

enum TVStyle {
    static let teal = Color(red: 0.44, green: 0.86, blue: 0.80)
    static let background = Color(red: 0.035, green: 0.055, blue: 0.07)
    static let panel = Color(red: 0.07, green: 0.10, blue: 0.12)
}

struct TVRootView: View {
    @ObservedObject var model: TVAppModel

    var body: some View {
        Group {
            if model.restoring {
                VStack(spacing: 24) { TVBrand(); ProgressView("Opening Charliflix…") }
            } else if model.signedIn {
                TVHomeView(model: model, playback: model.playback)
            } else { TVLoginView(model: model) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(TVStyle.background.ignoresSafeArea())
        .task { await model.restoreSignIn() }
        .alert("Charliflix", isPresented: Binding(get: { model.message != nil }, set: { if !$0 { model.dismissMessage() } })) {
            Button("OK") { model.dismissMessage() }
        } message: { Text(model.message ?? "") }
    }
}

struct TVBrand: View {
    var body: some View {
        HStack(spacing: 14) {
            Image(systemName: "tv").foregroundStyle(TVStyle.teal)
            Text("charliflix").fontWeight(.bold)
        }
        .font(.system(size: 36))
        .accessibilityElement(children: .combine)
    }
}

private struct TVLoginView: View {
    @ObservedObject var model: TVAppModel
    @State private var password = ""

    var body: some View {
        HStack(spacing: 110) {
            VStack(alignment: .leading, spacing: 26) {
                TVBrand()
                Text("Your channels.\nOn the big screen.")
                    .font(.system(size: 58, weight: .semibold)).lineSpacing(8)
                Text("Use the Siri Remote to browse, search and watch.\nSign in with your Charliflix access password.")
                    .font(.title3).foregroundStyle(.secondary).lineSpacing(6)
            }
            .frame(maxWidth: 750, alignment: .leading)
            VStack(alignment: .leading, spacing: 24) {
                Text("Welcome back").font(.title.bold())
                Text("charliflix.com").font(.title3).foregroundStyle(TVStyle.teal)
                SecureField("Access password", text: $password)
                    .textContentType(.password)
                    .onSubmit { submit() }
                    .accessibilityIdentifier("tvos.password")
                Button(action: submit) {
                    HStack { if model.busy { ProgressView() }; Text(model.busy ? "Signing in…" : "Sign in") }
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .disabled(model.busy || password.isEmpty)
                Text("A personal access password keeps your favorites in sync. Shared passwords use favorites saved on this TV.")
                    .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                if model.isSmokeMode {
                    Label("Offline simulator preview", systemImage: "network.slash")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            .padding(48)
            .frame(width: 610)
            .background(TVStyle.panel, in: RoundedRectangle(cornerRadius: 28))
        }
        .padding(80)
        .accessibilityIdentifier("tvos.login")
    }

    private func submit() {
        guard !password.isEmpty, !model.busy else { return }
        let submitted = password; password = ""
        Task { await model.signIn(password: submitted) }
    }
}

private enum TVDestination: String, Identifiable {
    case search, guide, settings, archive
    var id: String { rawValue }
}

private struct TVHomeView: View {
    @ObservedObject var model: TVAppModel
    @ObservedObject var playback: PlaybackStore
    @State private var destination: TVDestination?
    @State private var sheetPresented = false

    var body: some View {
        VStack(spacing: 26) {
            HStack(spacing: 30) {
                TVBrand()
                if model.isSmokeMode {
                    Text("Offline preview").font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                Button { open(.search) } label: { Label("Search Channels", systemImage: "magnifyingglass") }
                Button { open(.guide) } label: { Label("Guide", systemImage: "list.bullet.rectangle") }
                Button { open(.settings) } label: { Image(systemName: "gearshape").accessibilityLabel("Settings") }
            }
            HStack(alignment: .top, spacing: 44) {
                channelList.frame(width: 450)
                ScrollView {
                    if let selected = model.selectedChannel {
                        VStack(alignment: .leading, spacing: 22) {
                            HStack(alignment: .firstTextBaseline) {
                                Text(selected.name).font(.system(size: 40, weight: .semibold))
                                Spacer()
                                Text(playback.channel?.id == selected.id ? playback.phaseText : "Your next watch")
                                    .font(.callout).foregroundStyle(TVStyle.teal)
                            }
                            preview(selected)
                            HStack(spacing: 24) {
                                Button { model.watch(selected) } label: { Label("Watch \(selected.name)", systemImage: "play.fill") }
                                    .buttonStyle(.borderedProminent)
                                Button { Task { await model.toggleFavorite(selected) } } label: {
                                    Label(model.isFavorite(selected) ? "Unfavorite" : "Favorite", systemImage: model.isFavorite(selected) ? "star.fill" : "star")
                                }.disabled(model.favoriteSaving)
                                if playback.channel?.id == selected.id, playback.hasVideo {
                                    Button { playback.enterFullscreen() } label: { Image(systemName: "arrow.up.left.and.arrow.down.right").accessibilityLabel("Fullscreen") }
                                    Button { playback.fitToScreen.toggle() } label: { Image(systemName: playback.fitToScreen ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right").accessibilityLabel(playback.fitToScreen ? "Fit video" : "Fill screen") }
                                }
                            }
                            if selected.id == "1054", model.advancedArchive {
                                HStack(spacing: 24) {
                                    Button("Browse blocks") { open(.archive) }
                                    Button("Next block") { playback.nextArchiveBlock() }.disabled(playback.archive == nil)
                                    Button("Return to rotation") { playback.returnToRotation() }.disabled(playback.archive == nil)
                                }
                            }
                            programmeDetails(selected)
                        }
                        .padding(.horizontal, 12).padding(.bottom, 32)
                    } else {
                        ContentUnavailableView("Find your next channel", systemImage: "tv", description: Text("Open Search Channels to add favorites and start watching."))
                    }
                }
            }
        }
        .padding(.horizontal, 70).padding(.vertical, 42)
        .overlay(alignment: .bottom) {
            if let toast = model.toast {
                Label(toast, systemImage: "checkmark.circle.fill")
                    .font(.callout).padding(24).background(.regularMaterial, in: Capsule()).padding(.bottom, 22)
                    .accessibilityAddTraits(.updatesFrequently)
            }
        }
        .sheet(item: $destination, onDismiss: { sheetPresented = false }) { value in
            switch value {
            case .search: TVSearchView(model: model)
            case .guide: TVGuideView(model: model)
            case .settings: TVSettingsView(model: model, playback: playback)
            case .archive: TVArchiveView(model: model)
            }
        }
        .fullScreenCover(isPresented: Binding(get: { playback.isFullscreen && !sheetPresented }, set: { if !$0 { playback.leaveFullscreen() } }), onDismiss: { playback.finishPresentationTransition() }) {
            TVFullscreenPlayer(playback: playback)
        }
        .onPlayPauseCommand {
            if playback.hasVideo { playback.togglePlayback() }
            else if let selected = model.selectedChannel { model.watch(selected) }
        }
    }

    private func open(_ target: TVDestination) {
        // Keep the cover gated until UIKit confirms that the sheet is gone.
        // A channel can start tuning immediately without racing presentations.
        sheetPresented = true
        destination = target
    }

    private var channelList: some View {
        List {
            Section("Favorites · \(model.favorites.count)") {
                if model.favorites.isEmpty { Text("Add favorites in Search Channels.").font(.callout).foregroundStyle(.secondary) }
                ForEach(model.favorites) { channel in channelRow(channel) }
            }
            Section("Networks · \(model.networks.count)") {
                ForEach(model.networks) { channel in channelRow(channel) }
            }
        }
        .listStyle(.plain)
        .accessibilityIdentifier("tvos.channels")
    }

    private func channelRow(_ channel: TVChannel) -> some View {
        Button { model.select(channel) } label: {
            TVChannelLabel(channel: channel, programme: model.currentProgramme(channel), favorite: model.isFavorite(channel), selected: model.selectedChannel?.id == channel.id)
        }
        .contextMenu {
            Button("Watch now", systemImage: "play.fill") { model.watch(channel) }
            Button(model.isFavorite(channel) ? "Remove from favorites" : "Add to favorites", systemImage: "star") { Task { await model.toggleFavorite(channel) } }
        }
    }

    private func preview(_ channel: TVChannel) -> some View {
        ZStack {
            Color.black
            if playback.channel?.id == channel.id, playback.hasVideo, !playback.isFullscreen {
                TVNativePlayer(playback: playback, fullscreen: false).allowsHitTesting(false)
            } else {
                VStack(spacing: 18) {
                    Image(systemName: "tv").font(.system(size: 54)).foregroundStyle(TVStyle.teal)
                    Text("Your next watch").font(.title2.weight(.semibold))
                    Text("\(channel.name) is just a click away").font(.callout).foregroundStyle(.secondary)
                }
            }
            if playback.channel?.id == channel.id, playback.phase == .loading {
                ProgressView("Tuning in…").padding(24).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
            }
            if playback.channel?.id == channel.id, case .failed = playback.phase {
                Text("We couldn’t tune in. Select Watch to try again.")
                    .font(.callout).padding(24).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
            }
        }
        .aspectRatio(16.0 / 9.0, contentMode: .fit)
        .clipShape(RoundedRectangle(cornerRadius: 20))
        .overlay(RoundedRectangle(cornerRadius: 20).strokeBorder(.white.opacity(0.15)))
    }

    private func programmeDetails(_ channel: TVChannel) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            if channel.id == "1054", let archive = playback.archive, playback.channel?.id == channel.id {
                Text(archive.programTitle).font(.title3.bold())
                Text(archive.description ?? "Archive recordings include the original shows, breaks and bumps.")
                    .font(.callout).foregroundStyle(.secondary)
            } else if let now = model.currentProgramme(channel) {
                Text(now.title).font(.title3.bold())
                if let episode = now.subtitle ?? now.episode { Text(episode).font(.callout).foregroundStyle(TVStyle.teal) }
                if let description = now.description { Text(description).font(.callout).foregroundStyle(.secondary).lineLimit(3) }
                if let next = model.upcomingProgrammes(channel).first {
                    Text("Up next · \(TVFormatting.time(next.start)) · \(next.title)").font(.callout).foregroundStyle(.secondary)
                }
            } else {
                Text("Programme information isn’t available for this channel.").font(.callout).foregroundStyle(.secondary)
            }
        }
    }
}

struct TVChannelLabel: View {
    let channel: TVChannel
    let programme: TVProgramme?
    var favorite = false
    var selected = false

    var body: some View {
        HStack(spacing: 18) {
            Text(String(channel.name.split(separator: " ").prefix(2).compactMap(\.first)).uppercased())
                .font(.system(size: 22, weight: .bold)).frame(width: 66, height: 66)
                .background(TVStyle.teal.opacity(0.18), in: RoundedRectangle(cornerRadius: 12))
            VStack(alignment: .leading, spacing: 5) {
                Text(channel.name).font(.system(size: 25, weight: .semibold)).lineLimit(1)
                Text(programme?.title ?? channel.detail ?? "Live channel").font(.system(size: 21)).lineLimit(1).foregroundStyle(.secondary)
                if let episode = programme?.subtitle ?? programme?.episode {
                    Text(episode).font(.system(size: 18)).lineLimit(1).foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 6)
            if favorite { Image(systemName: "star.fill").font(.caption).foregroundStyle(TVStyle.teal) }
            if selected { Circle().fill(TVStyle.teal).frame(width: 8, height: 8) }
        }
        .frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 8)
    }
}

enum TVFormatting {
    static func time(_ milliseconds: Int64) -> String {
        Date(timeIntervalSince1970: Double(milliseconds) / 1000).formatted(date: .omitted, time: .shortened)
    }
    static func duration(_ seconds: Double) -> String { "\(max(0, Int(seconds / 60))) min" }
}
