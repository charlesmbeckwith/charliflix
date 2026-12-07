import SwiftUI

struct TVSearchView: View {
    @ObservedObject var model: TVAppModel
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var sports = false

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 18) {
                HStack(spacing: 30) {
                    Toggle("Sports only", isOn: $sports).frame(maxWidth: 380)
                    Spacer()
                    Text("\(model.searchTotal) channels · Select for favorites · Hold to watch")
                        .font(.callout).foregroundStyle(.secondary)
                }
                .padding(.horizontal, 60)
                List {
                    ForEach(model.searchResults) { channel in
                        Button {
                            Task { await model.toggleFavorite(channel) }
                        } label: {
                            TVChannelLabel(channel: channel, programme: channel.currentProgramme ?? model.currentProgramme(channel), favorite: model.isFavorite(channel))
                        }
                        .contextMenu {
                            Button(model.isFavorite(channel) ? "Remove from favorites" : "Add to favorites", systemImage: model.isFavorite(channel) ? "star.slash" : "star") {
                                Task { await model.toggleFavorite(channel) }
                            }
                            Button("Watch now", systemImage: "play.fill") { dismiss(); model.watch(channel) }
                        }
                        .onAppear {
                            if model.searchResults.suffix(5).contains(where: { $0.id == channel.id }) {
                                Task { await model.loadMoreSearch() }
                            }
                        }
                    }
                    if model.searchLoading { ProgressView("Finding channels…") }
                    else if model.searchHasMore { Button("Load more channels") { Task { await model.loadMoreSearch() } } }
                    else if model.searchResults.isEmpty {
                        Text("No matching channels. Try a channel, show, sport or team name.")
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .navigationTitle("Search Channels")
            .searchable(text: $query, prompt: "Search by channel or show")
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
            .task(id: query + (sports ? ":sports" : ":all")) {
                do { try await Task.sleep(nanoseconds: 300_000_000) } catch { return }
                guard !Task.isCancelled else { return }
                await model.search(query: query, sports: sports)
            }
        }
        .overlay(alignment: .bottom) {
            if let toast = model.toast {
                Label(toast, systemImage: "checkmark.circle.fill")
                    .font(.callout).padding(24).background(.regularMaterial, in: Capsule()).padding(.bottom, 22)
                    .accessibilityAddTraits(.updatesFrequently)
            }
        }
        .accessibilityIdentifier("tvos.search")
    }
}

struct TVGuideView: View {
    @ObservedObject var model: TVAppModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                ForEach(model.favorites + model.networks.prefix(12).filter { !model.favorites.contains($0) }) { channel in
                    Section(channel.name) {
                        if let now = model.currentProgramme(channel) {
                            NavigationLink {
                                TVProgrammeDetail(model: model, channel: channel, programme: now, isCurrent: true, closeGuide: { dismiss() })
                            } label: { programmeRow(now, prefix: "Now") }
                        } else {
                            Button { dismiss(); model.watch(channel) } label: {
                                Label("Guide unavailable · Watch \(channel.name)", systemImage: "play.circle")
                            }
                        }
                        ForEach(model.upcomingProgrammes(channel)) { programme in
                            NavigationLink {
                                TVProgrammeDetail(model: model, channel: channel, programme: programme, isCurrent: false, closeGuide: { dismiss() })
                            } label: { programmeRow(programme, prefix: TVFormatting.time(programme.start)) }
                        }
                    }
                }
            }
            .navigationTitle("Guide")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } }
                ToolbarItem(placement: .primaryAction) { Button("Refresh") { Task { await model.refreshGuide() } } }
            }
            .task { await model.refreshGuide() }
        }
    }

    private func programmeRow(_ programme: TVProgramme, prefix: String) -> some View {
        HStack(alignment: .top, spacing: 30) {
            Text(prefix).foregroundStyle(TVStyle.teal).frame(width: 170, alignment: .leading)
            VStack(alignment: .leading, spacing: 8) {
                Text(programme.title).font(.title3)
                if let episode = programme.subtitle ?? programme.episode {
                    Text(episode).font(.callout).foregroundStyle(.secondary)
                }
            }
            Spacer()
            Text("\(TVFormatting.time(programme.start))–\(TVFormatting.time(programme.end))")
                .font(.callout).foregroundStyle(.secondary)
        }.padding(.vertical, 10)
    }
}

private struct TVProgrammeDetail: View {
    @ObservedObject var model: TVAppModel
    let channel: TVChannel
    let programme: TVProgramme
    let isCurrent: Bool
    let closeGuide: () -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                Text(channel.name).font(.title3).foregroundStyle(TVStyle.teal)
                Text(programme.title).font(.largeTitle.bold())
                if let episode = programme.subtitle ?? programme.episode { Text(episode).font(.title2) }
                Text("\(TVFormatting.time(programme.start))–\(TVFormatting.time(programme.end))").foregroundStyle(.secondary)
                Text(programme.description ?? "No description is available for this programme.")
                    .font(.title3).lineSpacing(8)
                if isCurrent {
                    Button { closeGuide(); model.watch(channel) } label: { Label("Watch now", systemImage: "play.fill") }
                        .buttonStyle(.borderedProminent)
                } else { Text("Upcoming programme · Times may change.").foregroundStyle(.secondary) }
            }
            .frame(maxWidth: 1100, alignment: .leading).padding(80)
        }
    }
}

struct TVArchiveView: View {
    @ObservedObject var model: TVAppModel
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Text("Choose a recording to start at its beginning. Return to rotation rejoins where the scheduled channel is now.")
                        .font(.callout).foregroundStyle(.secondary)
                }
                ForEach(model.blocks) { block in
                    Button {
                        guard let channel = model.channels.first(where: { $0.id == "1054" }) else { return }
                        dismiss(); model.watch(channel, blockID: block.id)
                    } label: {
                        VStack(alignment: .leading, spacing: 10) {
                            HStack {
                                Text(block.title).font(.title3)
                                Spacer()
                                Text(TVFormatting.duration(block.duration)).font(.callout).foregroundStyle(.secondary)
                            }
                            Text(block.description).font(.callout).foregroundStyle(.secondary).lineLimit(3)
                            if let year = block.year { Text(String(year)).font(.caption).foregroundStyle(TVStyle.teal) }
                        }
                        .padding(.vertical, 12)
                    }
                    .onAppear {
                        if model.blocks.suffix(5).contains(where: { $0.id == block.id }) {
                            Task { await model.loadMoreBlocks() }
                        }
                    }
                }
                if model.blocksLoading { ProgressView("Loading recordings…") }
                else if model.blocksHasMore { Button("Load more recordings") { Task { await model.loadMoreBlocks() } } }
                else if model.blocks.isEmpty { Text("No recordings match this search.").foregroundStyle(.secondary) }
            }
            .navigationTitle("Adult Swim Archive")
            .searchable(text: $query, prompt: "Search recordings")
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
            .task(id: query) {
                do { try await Task.sleep(nanoseconds: 300_000_000) } catch { return }
                guard !Task.isCancelled else { return }
                await model.searchBlocks(query: query)
            }
        }
    }
}

struct TVSettingsView: View {
    @ObservedObject var model: TVAppModel
    @ObservedObject var playback: PlaybackStore
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section("Your access") {
                    LabeledContent("Signed in as", value: model.displayName)
                    Text(model.profile == nil ? "This shared access password saves favorites only on this Apple TV." : "Favorites sync with the profile linked to your personal access password.")
                        .font(.callout).foregroundStyle(.secondary)
                }
                Section("Playback") {
                    Toggle("Fill screen (crops edges)", isOn: $playback.fitToScreen)
                    Toggle("Advanced Adult Swim Playback Controls", isOn: $model.advancedArchive)
                    Text("Advanced controls let you choose recordings, skip blocks and return to the live rotation. The native player lets you scrub within a recording.")
                        .font(.callout).foregroundStyle(.secondary)
                    Text("Playback pauses when Charliflix is sent to the background unless native picture-in-picture is active. Availability depends on your Apple TV and tvOS.")
                        .font(.callout).foregroundStyle(.secondary)
                }
                Section("Viewing data") {
                    if let profile = model.profile {
                        NavigationLink("See saved profile stats") { TVSavedStatsView(profile: profile) }
                    }
                    Text("This first Apple TV version does not record watched episodes or viewing time yet. Existing profile history and stats are preserved.")
                        .font(.callout).foregroundStyle(.secondary)
                }
                Section("About") {
                    LabeledContent("Server", value: "https://charliflix.com")
                    Text("Native Apple TV preview · Uses your existing Charliflix channels and access.")
                        .font(.callout).foregroundStyle(.secondary)
                }
                Section {
                    Button(role: .destructive) {
                        dismiss(); Task { await model.signOut() }
                    } label: { Text("Sign out").foregroundStyle(.red).frame(maxWidth: .infinity) }
                }
            }
            .navigationTitle("Settings")
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
        }
    }
}

private struct TVSavedStatsView: View {
    let profile: TVProfileSnapshot

    var body: some View {
        List {
            Section("Saved profile stats · \(profile.displayName)") {
                LabeledContent("Total watch time", value: TVFormatting.duration(Double(profile.stats.totalWatchMs) / 1000))
                LabeledContent("Viewing sessions", value: String(profile.stats.sessions.count))
                Text("These totals come from your existing profile. This Apple TV preview does not add viewing time yet.")
                    .font(.callout).foregroundStyle(.secondary)
            }
            Section("Most watched channels") {
                ForEach(profile.stats.channels.sorted { $0.watchMs > $1.watchMs }.prefix(20)) { channel in
                    LabeledContent(channel.name, value: TVFormatting.duration(Double(channel.watchMs) / 1000))
                }
            }
            Section("Most watched shows") {
                ForEach(profile.stats.shows.sorted { $0.watchMs > $1.watchMs }.prefix(20)) { show in
                    LabeledContent(show.title, value: TVFormatting.duration(Double(show.watchMs) / 1000))
                }
            }
        }
        .navigationTitle("Saved stats")
    }
}
