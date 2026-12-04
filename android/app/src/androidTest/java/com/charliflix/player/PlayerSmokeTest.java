package com.charliflix.player;

import android.app.Activity;
import android.app.Instrumentation;
import android.accessibilityservice.AccessibilityService;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.os.ParcelFileDescriptor;
import android.os.Looper;
import android.test.InstrumentationTestCase;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.util.DisplayMetrics;
import android.util.Log;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;

import org.json.JSONObject;
import org.json.JSONArray;

import java.io.ByteArrayOutputStream;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

/** Boots the shipped native runtime and real WebView; no TV feed is started. */
@SuppressWarnings("deprecation")
public final class PlayerSmokeTest extends InstrumentationTestCase {
    public void testPictureInPictureSnapshotValidation() throws Exception {
        JSONObject data = new JSONObject("{\"playing\":true,\"pictureInPictureEnabled\":true,\"videoWidth\":640,\"videoHeight\":480,\"rect\":{\"x\":200,\"y\":70,\"width\":500,\"height\":375},\"viewportWidth\":720,\"viewportHeight\":492}");
        PipPlaybackState playing = PipPlaybackState.parse(JSONObject.quote(data.toString()));
        assertTrue(playing.eligible);
        assertTrue(playing.playing);
        assertEquals(4.0 / 3, playing.aspectRatio.doubleValue(), 0.0001);
        data.put("playing", false);
        PipPlaybackState paused = PipPlaybackState.parse(JSONObject.quote(data.toString()));
        assertFalse(paused.eligible);
        assertFalse(paused.playing);
        assertEquals("Pausing retains video geometry", playing.aspectRatio, paused.aspectRatio);
        data.put("playing", true).put("pictureInPictureEnabled", false);
        assertFalse(PipPlaybackState.parse(JSONObject.quote(data.toString())).eligible);
        data.put("pictureInPictureEnabled", "true");
        assertFalse("String booleans are not trusted", PipPlaybackState.parse(JSONObject.quote(data.toString())).eligible);
        data.put("pictureInPictureEnabled", true).put("videoHeight", 0);
        assertSame(PipPlaybackState.IDLE, PipPlaybackState.parse(JSONObject.quote(data.toString())));
        for (String invalid : new String[] { null, "null", "true", "{}", "\"invalid\"", JSONObject.quote(new String(new char[8193])) }) {
            assertSame(PipPlaybackState.IDLE, PipPlaybackState.parse(invalid));
        }
    }

    public void testFitToScreenPreservesPanelAndSurvivesRecreation() throws Exception {
        Instrumentation instrumentation = getInstrumentation();
        Context context = instrumentation.getTargetContext();
        Intent launch = new Intent().setClassName(context.getPackageName(), MainActivity.class.getName()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        Activity activity = instrumentation.startActivitySync(launch);
        try {
            WebView web = awaitPlayer(activity);
            evaluate(web, "if(document.body.classList.contains('video-cover'))document.getElementById('fit-screen').click();true");
            assertEquals("Fit starts with the whole image visible", "\"contain\"", evaluate(web, "getComputedStyle(document.getElementById('video')).objectFit"));
            evaluate(web, "window.charliflixFitSmoke={before:(()=>{const r=document.getElementById('screen').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}})()};document.getElementById('fit-screen').click();true");
            assertEquals("Fit uses centered cover cropping", "true", evaluate(web, "document.body.classList.contains('video-cover')&&getComputedStyle(document.getElementById('video')).objectFit==='cover'&&document.getElementById('fit-screen').getAttribute('aria-pressed')==='true'"));
            assertEquals("Fit preserves the player's outer panel", "true", evaluate(web, "(()=>{const r=document.getElementById('screen').getBoundingClientRect(),b=window.charliflixFitSmoke.before;return ['x','y','width','height'].every(key=>Math.abs(r[key]-b[key])<1)})()"));
            assertEquals("Fit preference uses stable update-independent storage", "\"cover\"", evaluate(web, "localStorage.getItem('charliflix:video-fit')"));
            // Exercise reciprocal display shapes in the actual WebView. Cover
            // must remain active and fill each rectangle without imposing 4:3.
            for (String size : new String[] { "320,240", "640,180" }) {
                assertEquals("Cover fits both 4:3 and 32:9 viewing surfaces", "true", evaluate(web,
                        "(()=>{const [width,height]=[" + size + "],screen=document.getElementById('screen'),video=document.getElementById('video'),before=screen.getAttribute('style');screen.style.cssText='position:fixed;inset:auto;left:0;top:0;width:'+width+'px;height:'+height+'px;max-width:none;max-height:none;min-height:0';const r=video.getBoundingClientRect(),s=screen.getBoundingClientRect(),ok=getComputedStyle(video).objectFit==='cover'&&Math.abs(r.width-s.width)<3&&Math.abs(r.height-s.height)<3;before===null?screen.removeAttribute('style'):screen.setAttribute('style',before);return ok})()"));
            }
            Instrumentation.ActivityMonitor monitor = instrumentation.addMonitor(MainActivity.class.getName(), null, false);
            Activity original = activity;
            instrumentation.runOnMainSync(original::recreate);
            Activity recreated = instrumentation.waitForMonitorWithTimeout(monitor, 10000);
            instrumentation.removeMonitor(monitor);
            assertNotNull("Activity recreated with fit preference", recreated);
            activity = recreated;
            WebView replacement = awaitPlayer(recreated);
            assertEquals("Fit choice survives Activity recreation", "true", evaluate(replacement, "document.body.classList.contains('video-cover')&&getComputedStyle(document.getElementById('video')).objectFit==='cover'&&document.getElementById('fit-screen').getAttribute('aria-pressed')==='true'"));
            evaluate(replacement, "document.getElementById('fit-screen').click();true");
            assertEquals("The toggle restores the whole image", "true", evaluate(replacement, "!document.body.classList.contains('video-cover')&&getComputedStyle(document.getElementById('video')).objectFit==='contain'&&localStorage.getItem('charliflix:video-fit')==='contain'"));
            assertEquals("Fit checks never start an upstream stream", "true", evaluate(replacement, "document.getElementById('video').paused&&!document.getElementById('video').getAttribute('src')"));
        } finally { if (activity != null && !activity.isDestroyed()) finishAndWait(activity); }
    }

    public void testExplicitHideControlsAndControllerRevealWithoutStartingVideo() throws Exception {
        Instrumentation instrumentation = getInstrumentation();
        Context context = instrumentation.getTargetContext();
        Intent launch = new Intent().setClassName(context.getPackageName(), MainActivity.class.getName()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        Activity activity = instrumentation.startActivitySync(launch);
        WebView web = awaitPlayer(activity);
        JSONObject saved = new JSONObject(new JSONArray("[" + evaluate(web, "JSON.stringify({theater:localStorage.getItem('channel-room:theater')})") + "]").getString(0));
        try {
            evaluate(web, "if(document.body.classList.contains('theater-mode'))document.getElementById('theater').click();true");
            assertEquals("Inline playback does not offer Hide controls", "true", evaluate(web, "document.getElementById('hide-controls').hidden"));
            evaluate(web, "document.getElementById('theater').click();document.getElementById('hide-controls').focus();document.getElementById('hide-controls').click();document.querySelector('.player-controls').dispatchEvent(new FocusEvent('focusout',{bubbles:true}));document.querySelector('.player-controls').dispatchEvent(new PointerEvent('pointerleave'));true");
            awaitJavascript(web, "document.body.classList.contains('controls-hidden')&&document.querySelector('.player-controls').inert&&getComputedStyle(document.querySelector('.player-controls')).opacity==='0'", "true");
            assertEquals("Hidden playback controls cannot retain or receive focus", "true", evaluate(web, "document.getElementById('play-toggle').focus();document.activeElement===document.querySelector('.stage')"));
            // A real Android key passes through the native shell and the
            // shipped controller navigation script, rather than a JS shortcut.
            instrumentation.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_DPAD_RIGHT);
            awaitJavascript(web, "!document.body.classList.contains('controls-hidden')&&!document.querySelector('.player-controls').inert", "true");
            evaluate(web, "document.getElementById('hide-controls').click();document.querySelector('.stage').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));true");
            assertEquals("A new touch restores ordinary player controls", "true", evaluate(web, "!document.body.classList.contains('controls-hidden')&&!document.querySelector('.player-controls').inert"));
            evaluate(web, "document.getElementById('theater').click();true");
            assertEquals("Leaving theater restores the inline player", "true", evaluate(web, "document.getElementById('hide-controls').hidden&&!document.querySelector('.player-controls').inert&&!document.body.classList.contains('controls-hidden')"));
            assertEquals("Control visibility checks never start upstream playback", "true", evaluate(web, "document.getElementById('video').paused&&!document.getElementById('video').getAttribute('src')"));
        } finally {
            evaluate(web, restoreStorageScript(saved, "theater", "channel-room:theater") + "true");
            finishAndWait(activity);
        }
    }

    public void testLongChannelTextStaysInsideLandscapeAndPortraitLists() throws Exception {
        Instrumentation instrumentation = getInstrumentation();
        Context context = instrumentation.getTargetContext();
        String originalSize = shell("wm size");
        java.util.regex.Matcher sizes = java.util.regex.Pattern.compile("(?:Physical|Override) size: (\\d+x\\d+)").matcher(originalSize);
        String restoredSize = null;
        while (sizes.find()) restoredSize = sizes.group(1);
        assertNotNull("Original emulator display geometry available", restoredSize);
        Activity activity = null;
        WebView activeWeb = null;
        JSONObject savedLayout = null;
        try {
            shell("wm size 1080x810");
            Intent launch = new Intent().setClassName(context.getPackageName(), MainActivity.class.getName()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            activity = instrumentation.startActivitySync(launch);
            WebView web = awaitPlayer(activity);
            activeWeb = web;
            savedLayout = new JSONObject(new JSONArray("[" + evaluate(web, "JSON.stringify({searchPlacement:localStorage.getItem('charliflix:search-placement:v1')})") + "]").getString(0));
            evaluate(web, "window.CharliflixSettings.setSearchPlacement('lineup');true");
            // The guide owns programme labels and may replace direct DOM
            // fixtures after an asynchronous real-provider response. Reload
            // under deterministic local guide metadata before measuring them.
            installLayoutGuideFixture(web);
            instrumentation.runOnMainSync(web::reload);
            awaitJavascript(web, "!![...document.querySelectorAll('.channel-now')].find(label=>label.textContent==='The Extremely Long Television Show Name And Its Special Anniversary Presentation')", "true");
            web = awaitPlayer(activity);
            awaitJavascript(web, "innerWidth>innerHeight", "true");
            assertLongTextLayout(context, web, "landscape");
            shell("wm size 540x1032");
            awaitJavascript(web, "innerWidth<innerHeight&&innerWidth<=400", "true");
            assertFalse("Responsive screen-layout changes preserve the Activity", activity.isDestroyed());
            AtomicReference<WebView> portraitWeb = new AtomicReference<>();
            Activity portraitActivity = activity;
            instrumentation.runOnMainSync(() -> portraitWeb.set(findWebView(portraitActivity.findViewById(android.R.id.content))));
            assertSame("Responsive layout retains the same video WebView", web, portraitWeb.get());
            assertLongTextLayout(context, web, "portrait");
        } finally {
            if (activeWeb != null && savedLayout != null) evaluate(activeWeb, restoreStorageScript(savedLayout, "searchPlacement", "charliflix:search-placement:v1") + "true");
            if (activity != null) finishAndWait(activity);
            shell("wm size " + restoredSize);
        }
    }

    private void assertLongTextLayout(Context context, WebView web, String orientation) throws Exception {
        evaluate(web, "window.charliflixLayoutSmoke={ready:false};for(const card of document.querySelectorAll('.channel-card')){card.querySelector('.channel-name').textContent='Channel';card.querySelector('.channel-now').textContent='Show';const episode=card.querySelector('.channel-episode');if(episode){episode.hidden=false;episode.textContent='Episode'}}window.CharliflixScrollText?.refresh();requestAnimationFrame(()=>requestAnimationFrame(()=>window.charliflixLayoutSmoke.ready=true));true");
        awaitJavascript(web, "window.charliflixLayoutSmoke.ready===true", "true");
        awaitStablePlayerLayout(web);
        if ("portrait".equals(orientation)) {
            assertEquals("Phone portrait channel sections stack at the full available list width", "true", evaluate(web,
                    "(()=>{const all=document.querySelector('.channel-panes').getBoundingClientRect(),favorite=document.getElementById('favorite-channels').parentElement.getBoundingClientRect(),network=document.getElementById('network-channels').parentElement.getBoundingClientRect();return innerWidth<=540&&innerHeight>innerWidth&&Math.abs(favorite.x-network.x)<=1&&Math.abs(favorite.width-all.width)<=1&&Math.abs(network.width-all.width)<=1&&favorite.bottom<=network.top+1})()"));
            assertPortraitFrameAndListAllocation(web);
            assertReadableChannelPanes(web, 0);
        }
        evaluate(web, "window.charliflixLayoutSmoke={baseline:(()=>{const r=document.getElementById('screen').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}})()};for(const card of document.querySelectorAll('.channel-card')){card.querySelector('.channel-name').textContent='A Very Long Channel Name That Must Never Reach Into The Video Panel';card.querySelector('.channel-now').textContent='The Extremely Long Television Show Name And Its Special Anniversary Presentation';let episode=card.querySelector('.channel-episode');if(!episode){episode=document.createElement('span');episode.className='channel-episode';card.querySelector('.channel-copy').appendChild(episode)}episode.hidden=false;episode.textContent='Season 12 Episode 24: A Very Long Episode Name That Needs Its Own Scrolling Text Row'}window.CharliflixScrollText?.refresh();requestAnimationFrame(()=>requestAnimationFrame(()=>window.charliflixLayoutSmoke.ready=true));true");
        awaitJavascript(web, "window.charliflixLayoutSmoke.ready===true", "true");
        awaitStablePlayerLayout(web);
        assertEquals("Channel labels retain usable width inside the list", "true", evaluate(web, "[...document.querySelectorAll('.channel-copy')].every(copy=>copy.clientWidth>=24)"));
        try {
            awaitJavascript(web, "!!document.querySelector('.channel-now.scroll-text.is-overflowing.text-visible .scroll-text-track')", "true");
        } catch (AssertionError failure) {
            fail("Visible overflowing show marquee did not initialize (" + orientation + "): " + evaluate(web, "JSON.stringify({width:innerWidth,height:innerHeight,labels:[...document.querySelectorAll('.channel-now')].map(label=>({text:label.textContent,classes:label.className,width:label.clientWidth,rect:label.getBoundingClientRect().toJSON(),trackWidth:label.firstElementChild?.getBoundingClientRect().width}))})"));
        }
        assertContinuousShowMarquee(web);
        String encoded = evaluate(web, "JSON.stringify((()=>{const b=document.querySelector('.sidebar').getBoundingClientRect(),s=document.getElementById('screen').getBoundingClientRect();return {orientation:'" + orientation + "',width:innerWidth,height:innerHeight,documentWidth:document.documentElement.scrollWidth,documentHeight:document.documentElement.scrollHeight,sidebarRight:b.right,baseline:window.charliflixLayoutSmoke.baseline,screen:{x:s.x,y:s.y,width:s.width,height:s.height},cards:[...document.querySelectorAll('.channel-card')].map(card=>{const r=card.getBoundingClientRect(),p=card.closest('section').getBoundingClientRect();return {right:r.right,sectionRight:p.right}}),scrollingLabels:document.querySelectorAll('.channel-card .scroll-text.is-overflowing').length}})())");
        String json = new JSONArray("[" + encoded + "]").getString(0);
        JSONObject evidence = new JSONObject(json);
        assertTrue("Long labels cannot widen the document", evidence.getDouble("documentWidth") <= evidence.getDouble("width") + 2);
        assertTrue("Long labels cannot grow the whole document", evidence.getDouble("documentHeight") <= evidence.getDouble("height") + 2);
        JSONArray cards = evidence.getJSONArray("cards");
        for (int i = 0; i < cards.length(); i++) {
            JSONObject card = cards.getJSONObject(i);
            assertTrue("Card remains inside the sidebar", card.getDouble("right") <= evidence.getDouble("sidebarRight") + 1);
            assertTrue("Card cannot overlap its neighboring section", card.getDouble("right") <= card.getDouble("sectionRight") + 1);
        }
        JSONObject before = evidence.getJSONObject("baseline"), after = evidence.getJSONObject("screen");
        for (String key : new String[] { "x", "y", "width", "height" }) {
            assertEquals("Long labels preserve the existing video " + key, before.getDouble(key), after.getDouble(key), 1.0);
        }
        assertTrue("Overflowing labels activate bounded scrolling", evidence.getInt("scrollingLabels") > 0);
        assertAdaptiveControlsAndChannelScrolling(web);
        File directory = context.getExternalFilesDir(null);
        assertNotNull("Layout evidence directory available", directory);
        Files.write(new File(directory, "charliflix-layout-" + orientation + ".json").toPath(), json.getBytes(StandardCharsets.UTF_8));
        Bitmap image = stableScreenshot(context, web);
        try (FileOutputStream output = new FileOutputStream(new File(directory, "charliflix-layout-" + orientation + ".png"))) {
            assertTrue(image.compress(Bitmap.CompressFormat.PNG, 100, output));
        } finally { image.recycle(); }
    }

    private void assertContinuousShowMarquee(WebView web) throws Exception {
        // Inspect the browser's running CSS animation, not a mirrored motion
        // formula. One real title remains available to assistive technology.
        String encoded = evaluate(web, "JSON.stringify((()=>{const label=document.querySelector('.channel-now.scroll-text.is-overflowing.text-visible'),track=label.querySelector('.scroll-text-track'),copy=track.querySelector('.scroll-text-copy'),style=getComputedStyle(track),animation=track.getAnimations()[0];if(!animation)return {missing:true};const duration=animation.effect.getTiming().duration;animation.pause();const x=part=>{animation.currentTime=duration*part;return new DOMMatrixReadOnly(getComputedStyle(track).transform).m41};const points=[x(.25),x(.5),x(.75),x(1.25)];animation.currentTime=0;animation.play();return {direction:style.animationDirection,timing:style.animationTimingFunction,iterations:style.animationIterationCount,text:label.textContent,realText:track.querySelector('.scroll-text-content').textContent,copyHidden:copy.getAttribute('aria-hidden'),copyText:copy.getAttribute('data-scroll-text'),points,children:track.children.length}})())");
        JSONObject evidence = new JSONObject(new JSONArray("[" + encoded + "]").getString(0));
        assertFalse("Visible show titles have a running marquee", evidence.optBoolean("missing"));
        assertEquals("The marquee always travels in one direction", "normal", evidence.getString("direction"));
        assertEquals("The marquee moves at a steady speed", "linear", evidence.getString("timing"));
        assertEquals("The marquee repeats continuously", "infinite", evidence.getString("iterations"));
        assertEquals("The repeat is hidden from accessibility", "true", evidence.getString("copyHidden"));
        assertEquals("The repeat contains the complete show title", evidence.getString("realText"), evidence.getString("copyText"));
        assertEquals("The accessible title is present once", evidence.getString("realText"), evidence.getString("text"));
        assertEquals("Exactly one original and one repeat exist", 2, evidence.getInt("children"));
        JSONArray points = evidence.getJSONArray("points");
        assertTrue("The text moves left during the whole cycle", points.getDouble(0) < 0 && points.getDouble(1) < points.getDouble(0) && points.getDouble(2) < points.getDouble(1));
        assertEquals("The next cycle repeats rather than bouncing backwards", points.getDouble(0), points.getDouble(3), 1.0);
        assertEquals("Each quarter moves the same distance", points.getDouble(1) - points.getDouble(0), points.getDouble(2) - points.getDouble(1), 1.0);
        evaluate(web, "for(let i=0;i<4;i++)window.CharliflixScrollText.refresh();true");
        awaitJavascript(web, "[...document.querySelectorAll('.channel-now .scroll-text-track')].every(track=>track.children.length===2&&track.querySelectorAll('.scroll-text-copy').length===1)", "true");
        assertEquals("Focused channel outline has no outside gap", "true", evaluate(web, "(()=>{const card=document.querySelector('.channel-card');card.focus();return card.matches(':focus-visible')&&parseFloat(getComputedStyle(card).outlineOffset)<=0})()"));
    }

    private void assertPortraitFrameAndListAllocation(WebView web) throws Exception {
        String encoded = evaluate(web, "JSON.stringify((()=>{const screen=document.getElementById('screen').getBoundingClientRect(),stage=document.querySelector('.stage').getBoundingClientRect(),controls=document.querySelector('.player-controls').getBoundingClientRect(),sidebar=document.querySelector('.sidebar').getBoundingClientRect(),list=document.querySelector('.channel-panes').getBoundingClientRect(),workspace=document.querySelector('.workspace');return {normal:!document.body.classList.contains('theater-mode')&&!document.fullscreenElement,width:screen.width,height:screen.height,stageBottom:stage.bottom,controlsBottom:controls.bottom,sidebarTop:sidebar.top,listBottom:list.bottom,workspaceBottom:workspace.getBoundingClientRect().bottom,rowGap:parseFloat(getComputedStyle(workspace).rowGap)||0}})())");
        JSONObject frame = new JSONObject(new JSONArray("[" + encoded + "]").getString(0));
        assertTrue("The aspect-ratio fixture uses ordinary portrait playback", frame.getBoolean("normal"));
        assertEquals("Normal portrait uses a 4:3 video frame", frame.getDouble("width") * 3.0 / 4.0, frame.getDouble("height"), 1.0);
        assertEquals("The stage reserves no unused height beneath its controls", frame.getDouble("controlsBottom"), frame.getDouble("stageBottom"), 1.0);
        assertEquals("The channel area follows the compact stage without a leftover video gap", frame.getDouble("stageBottom") + frame.getDouble("rowGap"), frame.getDouble("sidebarTop"), 1.0);
        assertEquals("The shared channel list receives the remaining workspace height", frame.getDouble("workspaceBottom"), frame.getDouble("listBottom"), 1.0);
    }

    private void assertAdaptiveControlsAndChannelScrolling(WebView web) throws Exception {
        assertReadableChannelPanes(web, 84);
        assertEquals("Seek actions stay visible on one bounded controls row", "true", evaluate(web,
                "(()=>{const row=document.querySelector('.player-controls'),r=row.getBoundingClientRect(),left=document.querySelector('.controls-left').getBoundingClientRect(),right=document.querySelector('.controls-right').getBoundingClientRect(),ids=['play-toggle','seek-back','seek-forward','fullscreen'];return left.right<=right.left+1&&ids.every(id=>{const e=document.getElementById(id),b=e.getBoundingClientRect();return e.getClientRects().length>0&&b.width>=32&&b.left>=r.left-1&&b.right<=r.right+1&&b.top>=r.top-1&&b.bottom<=r.bottom+1})})()"));
        assertEquals("LIVE and quality stay above the video", "true", evaluate(web, "!!document.querySelector('.now-heading #go-live')&&!!document.querySelector('.now-heading #quality-label')"));
        assertEquals("Search Channels has one shared fixed header above both sections", "true", evaluate(web,
                "(()=>{const button=document.getElementById('search-channels'),r=button.getBoundingClientRect(),panes=document.querySelector('.channel-panes').getBoundingClientRect(),headers=[...document.querySelectorAll('.channel-pane-heading')].map(header=>header.getBoundingClientRect());return button.parentElement.id==='lineup-search'&&!button.closest('.channel-pane')&&r.width>0&&Math.abs(r.left-panes.left)<=2&&Math.abs(r.right-panes.right)<=2&&headers.every(header=>r.bottom<=header.top+1)})()"));
        if ("true".equals(evaluate(web, "innerHeight>innerWidth"))) {
            assertEquals("Portrait scrolls all Favorites then Networks in one surface with sticky section headings", "true", evaluate(web,
                    "(()=>{const common=document.querySelector('.channel-panes'),favorite=document.getElementById('favorite-channels'),network=document.getElementById('network-channels'),headers=[favorite,network].map(pane=>pane.parentElement.querySelector('.channel-pane-heading')),screen=document.getElementById('screen'),search=document.getElementById('search-channels'),s=screen.getBoundingClientRect(),q=search.getBoundingClientRect(),y=scrollY,original=common.scrollTop;let ok=['auto','scroll'].includes(getComputedStyle(common).overflowY)&&common.scrollHeight>common.clientHeight&&[favorite,network].every(pane=>getComputedStyle(pane).overflowY==='visible')&&headers.every(header=>getComputedStyle(header).position==='sticky');common.scrollTop=0;const bounds=common.getBoundingClientRect();ok=ok&&favorite.parentElement.getBoundingClientRect().bottom<=network.parentElement.getBoundingClientRect().top+1;common.scrollTop=40;ok=ok&&Math.abs(headers[0].getBoundingClientRect().top-bounds.top)<=1;const networkStart=common.scrollTop+headers[1].getBoundingClientRect().top-bounds.top;common.scrollTop=networkStart;const first=network.querySelector('.channel-card').getBoundingClientRect();ok=ok&&first.top>=headers[1].getBoundingClientRect().bottom-1&&first.bottom<=bounds.bottom+1;common.scrollTop=networkStart+20;ok=ok&&Math.abs(headers[1].getBoundingClientRect().top-bounds.top)<=1;const after=screen.getBoundingClientRect(),next=search.getBoundingClientRect();ok=ok&&scrollY===y&&['x','y','width','height'].every(key=>Math.abs(s[key]-after[key])<=1)&&Math.abs(next.x-q.x)<=1&&Math.abs(next.y-q.y)<=1;common.scrollTop=original;return ok})()"));
        } else {
            assertEquals("Landscape channel panes scroll independently without moving the video or Search", "true", evaluate(web,
                    "(()=>{const panes=[document.getElementById('favorite-channels'),document.getElementById('network-channels')],screen=document.getElementById('screen'),baseline=screen.getBoundingClientRect(),search=document.getElementById('search-channels'),searchBefore=search.getBoundingClientRect(),scrollYBefore=scrollY;for(const pane of panes){const other=panes.find(p=>p!==pane),own=pane.scrollTop,neighbor=other.scrollTop,heading=pane.parentElement.querySelector('.channel-pane-heading'),h=heading.getBoundingClientRect(),css=getComputedStyle(pane);if(!['auto','scroll'].includes(css.overflowY)||pane.clientHeight<=0)return false;pane.scrollTop=pane.scrollHeight;const after=screen.getBoundingClientRect(),searchAfter=search.getBoundingClientRect();if(other.scrollTop!==neighbor||scrollY!==scrollYBefore||Math.abs(heading.getBoundingClientRect().top-h.top)>1||Math.abs(after.x-baseline.x)>1||Math.abs(after.y-baseline.y)>1||Math.abs(searchAfter.x-searchBefore.x)>1||Math.abs(searchAfter.y-searchBefore.y)>1)return false;pane.scrollTop=own;}return true})()"));
        }
        boolean compact = "false".equals(evaluate(web, "document.getElementById('volume-open').hidden"));
        if (compact) {
            evaluate(web, "document.getElementById('volume-open').click();true");
            awaitJavascript(web, "document.getElementById('volume-popover').open", "true");
            assertEquals("Compact volume opens the usable full slider", "true", evaluate(web, "document.querySelector('#volume-popover #volume').getBoundingClientRect().width>=40"));
            assertVolumePillInteraction(web);
            evaluate(web, "document.querySelector('#volume-popover [data-close-player-popup]').click();true");
        } else {
            assertEquals("When space permits the full volume slider remains inline", "true", evaluate(web, "document.querySelector('.player-controls #volume').getBoundingClientRect().width>=40"));
            assertVolumePillInteraction(web);
        }
    }

    private void assertVolumePillInteraction(WebView web) throws Exception {
        // Synthetic DOM pointer events exercise the shipped WebView handlers;
        // this does not claim trusted touchscreen dragging or volume listening.
        evaluate(web, "window.charliflixVolumeSmoke={value:document.getElementById('video').volume,range:document.getElementById('volume').value,screen:document.getElementById('screen').getBoundingClientRect().toJSON(),row:document.querySelector('.player-controls').getBoundingClientRect().toJSON()};(()=>{const range=document.getElementById('volume'),r=range.getBoundingClientRect();range.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,cancelable:true,isPrimary:true,button:0,pointerId:77,pointerType:'touch',clientX:r.left+r.width/2,clientY:r.top+r.height/2}))})();true");
        awaitJavascript(web, "window.CharliflixPlayerControls.isVolumeAdjusting()&&(()=>{const r=document.getElementById('volume-inline').getBoundingClientRect();return Math.abs(r.width-Math.min(420,innerWidth-16))<=1&&Math.abs(r.height-56)<=1&&r.left>=7&&r.right<=innerWidth-7})()", "true");
        assertEquals("Expanding the volume target does not jump volume or move the video and toolbar", "true", evaluate(web, "(()=>{const saved=window.charliflixVolumeSmoke,screen=document.getElementById('screen').getBoundingClientRect(),row=document.querySelector('.player-controls').getBoundingClientRect();return document.getElementById('video').volume===saved.value&&document.getElementById('volume').value===saved.range&&['x','y','width','height'].every(key=>Math.abs(screen[key]-saved.screen[key])<=1&&Math.abs(row[key]-saved.row[key])<=1)})()"));
        evaluate(web, "document.getElementById('volume').dispatchEvent(new PointerEvent('pointercancel',{bubbles:true,cancelable:true,isPrimary:true,pointerId:77,pointerType:'touch'}));true");
        awaitJavascript(web, "!window.CharliflixPlayerControls.isVolumeAdjusting()&&!document.getElementById('volume-inline').classList.contains('volume-liquid')&&!document.querySelector('.volume-placeholder')", "true");
        assertEquals("Cancelling volume adjustment restores the original controls and volume", "true", evaluate(web, "(()=>{const saved=window.charliflixVolumeSmoke,screen=document.getElementById('screen').getBoundingClientRect(),row=document.querySelector('.player-controls').getBoundingClientRect();return document.getElementById('video').volume===saved.value&&document.getElementById('volume').value===saved.range&&['x','y','width','height'].every(key=>Math.abs(screen[key]-saved.screen[key])<=1&&Math.abs(row[key]-saved.row[key])<=1)})()"));
    }

    private void assertReadableChannelPanes(WebView web, int minimumHeight) throws Exception {
        String encoded = evaluate(web, "JSON.stringify(['favorite-channels','network-channels'].map(id=>{const pane=document.getElementById(id),cards=[...pane.querySelectorAll('.channel-card')],portrait=innerHeight>innerWidth,common=document.querySelector('.channel-panes'),heading=pane.parentElement.querySelector('.channel-pane-heading');return {id,scrollSurface:portrait?'shared':'independent',height:portrait?common.clientHeight-heading.getBoundingClientRect().height:pane.clientHeight,cardCount:cards.length,tallestCard:Math.max(0,...cards.map(card=>card.getBoundingClientRect().height))}}))");
        JSONArray panes = new JSONArray(new JSONArray("[" + encoded + "]").getString(0));
        for (int index = 0; index < panes.length(); index++) {
            JSONObject pane = panes.getJSONObject(index);
            assertTrue("The readability fixture contains channel cards: " + pane, pane.getInt("cardCount") > 0);
            double required = Math.max(minimumHeight, Math.ceil(pane.getDouble("tallestCard")));
            assertTrue("A channel pane must show at least one complete row (required " + required + "): " + pane,
                    pane.getDouble("height") >= required);
        }
    }

    private void awaitStablePlayerLayout(WebView web) throws Exception {
        // A viewport's first resize frame can precede WebView text sizing and
        // the adaptive controls' ResizeObserver pass. Wait for the actual
        // visual state, then require a stable geometry interval before using
        // either side of the short-title/long-title comparison. Do not relax
        // the comparison itself: a settled content-induced resize must fail.
        CountDownLatch visualState = new CountDownLatch(1);
        getInstrumentation().runOnMainSync(() -> web.postVisualStateCallback(android.os.SystemClock.uptimeMillis(),
                new WebView.VisualStateCallback() {
                    @Override public void onComplete(long requestId) { visualState.countDown(); }
                }));
        assertTrue("WebView reached its layout visual state", visualState.await(5, TimeUnit.SECONDS));
        evaluate(web,
                "(()=>{const state=window.charliflixStableLayout={done:false,timedOut:false,samples:0,changes:0},started=performance.now();let anchor=null,stableSince=0;" +
                "const sample=()=>{const selectors=['#screen','.stage','.workspace','.sidebar','.channel-panes','.player-controls','.controls-left','.controls-right','.now-heading','.under-player','#favorite-channels','#network-channels','#lineup-search','#player-search','#search-channels'],values=[innerWidth,innerHeight,visualViewport?.width||innerWidth,visualViewport?.height||innerHeight];for(const selector of selectors){const r=document.querySelector(selector).getBoundingClientRect();values.push(r.x,r.y,r.width,r.height)}const controls=['picture-in-picture','fit-screen','theater','volume-inline','volume-open','player-more'];return {values,placement:controls.map(id=>{const e=document.getElementById(id);return [id,e.parentElement.id||e.parentElement.className,e.hidden,e.dataset.inMore||''].join(':')}).join('|'),fonts:document.fonts?.status||'loaded'}};" +
                "const same=(a,b)=>a.placement===b.placement&&a.fonts===b.fonts&&a.values.every((value,i)=>Math.abs(value-b.values[i])<=.25);" +
                "function frame(now){const current=sample();state.samples++;state.last=current;if(!anchor||!same(anchor,current)||current.fonts!=='loaded'){anchor=current;stableSince=now;state.changes++;state.anchor=current}if(current.fonts==='loaded'&&now-stableSince>=300&&state.samples>=3){state.done=true;state.stableMilliseconds=now-stableSince;return}if(now-started>=4000){state.timedOut=true;return}requestAnimationFrame(frame)}requestAnimationFrame(frame);return true})()");
        awaitJavascript(web, "window.charliflixStableLayout.done||window.charliflixStableLayout.timedOut", "true");
        assertEquals("Player geometry and control placement settle before comparison: " + evaluate(web, "JSON.stringify(window.charliflixStableLayout)"), "true", evaluate(web, "window.charliflixStableLayout.done"));
    }

    private Bitmap stableScreenshot(Context context, WebView web) throws Exception {
        // WebView layout can finish before the emulator compositor has replaced
        // the old orientation's surface. Let both settle before exporting proof.
        CountDownLatch visualState = new CountDownLatch(1);
        getInstrumentation().runOnMainSync(() -> web.postVisualStateCallback(android.os.SystemClock.uptimeMillis(),
                new WebView.VisualStateCallback() {
                    @Override public void onComplete(long requestId) { web.invalidate(); visualState.countDown(); }
                }));
        assertTrue("WebView reached the requested visual state", visualState.await(5, TimeUnit.SECONDS));
        getInstrumentation().waitForIdleSync();
        Thread.sleep(1000);
        getInstrumentation().waitForIdleSync();
        DisplayMetrics expected = new DisplayMetrics();
        getInstrumentation().runOnMainSync(() -> ((WindowManager) context.getSystemService(Context.WINDOW_SERVICE))
                .getDefaultDisplay().getRealMetrics(expected));
        Bitmap image = getInstrumentation().getUiAutomation().takeScreenshot();
        assertNotNull("Native screenshot captured after layout settled", image);
        assertEquals("Screenshot width matches the current display", expected.widthPixels, image.getWidth());
        assertEquals("Screenshot height matches the current display", expected.heightPixels, image.getHeight());
        return image;
    }

    private String shell(String command) throws Exception {
        try (ParcelFileDescriptor descriptor = getInstrumentation().getUiAutomation().executeShellCommand(command);
             InputStream input = new ParcelFileDescriptor.AutoCloseInputStream(descriptor);
             ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[1024];
            int length;
            while ((length = input.read(buffer)) != -1) { assertTrue(output.size() + length < 16384); output.write(buffer, 0, length); }
            return new String(output.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    public void testPictureInPictureLifecycleAndOrdinaryBackgroundSuspension() throws Exception {
        Instrumentation instrumentation = getInstrumentation();
        Context context = instrumentation.getTargetContext();
        assertTrue("Disposable emulator supports PiP", context.getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE));
        Intent launch = new Intent().setClassName(context.getPackageName(), MainActivity.class.getName()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        Activity activity = instrumentation.startActivitySync(launch);
        WebView web = awaitPlayer(activity);
        try {
            // Synthetic eligibility exercises actual Android PiP and lifecycle;
            // no upstream TV media or claimed real-stream playback is involved.
            evaluate(web, "window.charliflixPipSmoke={eligible:true,suspends:0};window.charliflixAndroidState=()=>({playing:window.charliflixPipSmoke.eligible,pictureInPictureEnabled:true,videoWidth:640,videoHeight:480,rect:{x:100,y:70,width:500,height:375},viewportWidth:innerWidth,viewportHeight:innerHeight});const nativeSuspend=window.charliflixSuspend;window.charliflixSuspend=()=>{window.charliflixPipSmoke.suspends++;nativeSuspend?.()};true");
            awaitNativeFlag(activity, "pipEligible", true);
            assertTrue("Home gesture accepted", instrumentation.getUiAutomation().performGlobalAction(AccessibilityService.GLOBAL_ACTION_HOME));
            awaitPictureInPicture(activity, true);
            awaitJavascript(web, "document.body.classList.contains('picture-in-picture')", "true");
            evaluate(web, "setTimeout(()=>window.charliflixPipSmoke.timer=true,25);true");
            awaitJavascript(web, "window.charliflixPipSmoke.timer===true", "true");
            assertEquals("Entering PiP must not suspend playback", "0", evaluate(web, "window.charliflixPipSmoke.suspends"));

            instrumentation.runOnMainSync(() -> context.startActivity(launch));
            awaitPictureInPicture(activity, false);
            awaitJavascript(web, "document.body.classList.contains('picture-in-picture')", "false");
            assertFalse("Single-task reentry preserves the player Activity", activity.isDestroyed());
            evaluate(web, "window.charliflixPipSmoke.eligible=false;true");
            awaitNativeFlag(activity, "pipEligible", false);
            assertTrue("Home gesture accepted while idle", instrumentation.getUiAutomation().performGlobalAction(AccessibilityService.GLOBAL_ACTION_HOME));
            awaitNativeFlag(activity, "stopped", true);
            assertFalse("Paused playback stays out of PiP", activity.isInPictureInPictureMode());
            instrumentation.runOnMainSync(() -> context.startActivity(launch));
            awaitNativeFlag(activity, "stopped", false);
            assertEquals("Ordinary backgrounding suspends playback once", "1", evaluate(web, "window.charliflixPipSmoke.suspends"));
        } finally { finishAndWait(activity); }
    }

    private void awaitNativeFlag(Activity activity, String name, boolean expected) throws Exception {
        java.lang.reflect.Field field = MainActivity.class.getDeclaredField(name);
        field.setAccessible(true);
        long deadline = android.os.SystemClock.elapsedRealtime() + 10000;
        do {
            AtomicReference<Boolean> current = new AtomicReference<>();
            getInstrumentation().runOnMainSync(() -> {
                try { current.set(field.getBoolean(activity)); } catch (IllegalAccessException invalid) { throw new AssertionError(invalid); }
            });
            if (current.get() == expected) return;
            Thread.sleep(100);
        } while (android.os.SystemClock.elapsedRealtime() < deadline);
        fail("Native flag " + name + " did not become " + expected);
    }

    private void awaitPictureInPicture(Activity activity, boolean expected) throws Exception {
        long deadline = android.os.SystemClock.elapsedRealtime() + 10000;
        do {
            AtomicReference<Boolean> current = new AtomicReference<>();
            getInstrumentation().runOnMainSync(() -> current.set(activity.isInPictureInPictureMode()));
            if (current.get() == expected) return;
            Thread.sleep(100);
        } while (android.os.SystemClock.elapsedRealtime() < deadline);
        fail("Activity PiP mode did not become " + expected);
    }

    private void awaitJavascript(WebView web, String script, String expected) throws Exception {
        long deadline = android.os.SystemClock.elapsedRealtime() + 5000;
        do {
            if (expected.equals(evaluate(web, script))) return;
            Thread.sleep(75);
        } while (android.os.SystemClock.elapsedRealtime() < deadline);
        assertEquals(expected, evaluate(web, script));
    }

    public void testRemoteNavigationBoundaries() throws Exception {
        assertTrue(policy("isArchiveVideo", "https://archive.org/download/example/episode.mp4"));
        assertTrue(policy("isArchiveVideo", "https://ia800000.us.archive.org/12/items/example/episode.mp4"));
        for (String value : new String[] {
                "http://archive.org/download/example/episode.mp4", "https://archive.org.evil.example/download/episode.mp4",
                "https://archive.org@evil.example/download/episode.mp4", "https://user:secret@archive.org/download/example/episode.mp4",
                "https://archive.org:444/download/example/episode.mp4", "https://archive.org/download/example/script.js",
                "https://archive.org/services/example.mp4", "https://archive.org/download/example/episode.mp4#fragment",
                "https://evil.example/episode.mp4", "file:///sdcard/episode.mp4" }) {
            assertFalse("Reject remote video: " + value, policy("isArchiveVideo", value));
        }
        assertTrue(policy("isExternalLink", "https://github.com/charlesmbeckwith/charliflix/releases/tag/v0.3.8"));
        assertTrue(policy("isExternalLink", "https://github.com/charlesmbeckwith/charliflix/releases/latest"));
        assertTrue(policy("isExternalLink", "https://spelunkr.tv/"));
        assertTrue(policy("isExternalLink", "https://epgtalk.com/api.html"));
        for (String value : new String[] {
                "https://github.com/other/project/releases/latest", "https://github.com.evil.example/charlesmbeckwith/charliflix/releases/latest",
                "https://github.com/charlesmbeckwith/charliflix/releases/tag/v0.3.8?next=evil", "https://spelunkr.tv/sign-in",
                "https://epgtalk.com/api/now/us.json", "https://epgtalk.com.evil.example/api.html",
                "javascript:alert(1)", "intent://settings", "http://spelunkr.tv/" }) {
            assertFalse("Reject external link: " + value, policy("isExternalLink", value));
        }
    }

    private static boolean policy(String name, String value) throws Exception {
        java.lang.reflect.Method method = MainActivity.class.getDeclaredMethod(name, String.class);
        method.setAccessible(true);
        return (Boolean) method.invoke(null, value);
    }

    public void testFavoriteSearchRemovalAndPreferencesSurviveRecreation() throws Exception {
        Instrumentation instrumentation = getInstrumentation();
        Context context = instrumentation.getTargetContext();
        Intent launch = new Intent().setClassName(context.getPackageName(), MainActivity.class.getName()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        Activity activity = instrumentation.startActivitySync(launch);
        WebView web = awaitPlayer(activity);
        JSONObject saved = new JSONObject(new JSONArray("[" + evaluate(web, "JSON.stringify({favorites:localStorage.getItem('charliflix:favorites:v1'),advanced:localStorage.getItem('charliflix:advanced-settings:v1'),searchPlacement:localStorage.getItem('charliflix:search-placement:v1')})") + "]").getString(0));
        try {
            // Intercept only the local catalog search endpoint. The real native
            // runtime, shipped UI and WebView execute normally; no provider or
            // TV playback is needed to exercise these interactions.
            AtomicReference<String> searchRequest = new AtomicReference<>("");
            installSearchFixture(web, searchRequest);
            evaluate(web, "window.CharliflixSettings.setAdvancedEnabled(false);window.CharliflixSettings.setSearchPlacement('lineup');localStorage.setItem('charliflix:favorites:v1',JSON.stringify({version:1,ids:[]}));dispatchEvent(new StorageEvent('storage',{key:'charliflix:favorites:v1'}));true");
            awaitJavascript(web, "document.querySelectorAll('#favorite-channels .channel-card').length", "0");
            awaitJavascript(web, "document.querySelector('.feed-control').hidden", "true");
            assertEquals("Exactly one top Guide button has its grid icon", "true", evaluate(web, "document.querySelectorAll('[data-open-guide]').length===1&&!!document.querySelector('.topbar #open-guide svg')&&!document.querySelector('.player-controls [data-open-guide]')"));
            evaluate(web, "window.charliflixLibrarySmoke={title:document.getElementById('now-title').textContent,queue:localStorage.getItem('charliflix:scheduled-tunes')};document.getElementById('search-channels').click();true");
            awaitJavascript(web, "document.querySelectorAll('.channel-search-result[data-id=\"51\"]').length", "1");
            assertEquals("Search displays show, episode and current-airing context", "true", evaluate(web, "(()=>{const text=document.querySelector('.channel-search-result').textContent;return text.includes('Now')&&text.includes('Fixture Show')&&text.includes('Fixture Episode')&&text.includes('S01E01')})()"));
            evaluate(web, "const q=document.getElementById('channel-search-query');q.value='fixture';q.dispatchEvent(new Event('input',{bubbles:true}));const sports=document.getElementById('channel-search-sports');sports.checked=true;sports.dispatchEvent(new Event('change',{bubbles:true}));true");
            awaitJavascript(web, "document.querySelectorAll('.channel-search-result[data-id=\"51\"]').length", "1");
            assertTrue("Search sends its query and Sports filter to the local API", searchRequest.get().contains("q=fixture") && searchRequest.get().contains("sports=1"));
            evaluate(web, "document.querySelector('.channel-search-result[data-id=\"51\"]').click();document.getElementById('close-channel-search').click();true");
            awaitJavascript(web, "document.querySelectorAll('#favorite-channels .channel-card[data-id=\"51\"]').length", "1");
            assertEquals("Adding a search result never tunes or schedules it", "true", evaluate(web, "document.getElementById('now-title').textContent===window.charliflixLibrarySmoke.title&&localStorage.getItem('charliflix:scheduled-tunes')===window.charliflixLibrarySmoke.queue&&document.getElementById('video').paused&&!document.getElementById('video').getAttribute('src')"));
            evaluate(web, "document.querySelector('#favorite-channels .channel-card[data-id=\"51\"]').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,isPrimary:true,button:0,clientX:20,clientY:20}));true");
            awaitJavascript(web, "document.getElementById('favorite-remove-dialog').open", "true");
            assertEquals("Touch removal confirmation has no preselected action or native text selection", "true", evaluate(web, "document.activeElement===document.getElementById('favorite-remove-dialog')&&getComputedStyle(document.querySelector('#favorite-channels .channel-name')).userSelect==='none'&&getSelection().rangeCount===0"));
            assertEquals("Long press asks before removing the favorite", "1", evaluate(web, "document.querySelectorAll('#favorite-channels .channel-card[data-id=\"51\"]').length"));
            evaluate(web, "document.querySelector('#favorite-remove-dialog .secondary-button').click();document.querySelector('#favorite-channels .channel-card[data-id=\"51\"]').dispatchEvent(new KeyboardEvent('keydown',{key:'i',bubbles:true,cancelable:true}));true");
            assertEquals("Keyboard removal confirmation focuses Cancel", "true", evaluate(web, "document.getElementById('favorite-remove-dialog').open&&document.activeElement===document.querySelector('#favorite-remove-dialog .secondary-button')"));
            evaluate(web, "document.querySelector('#favorite-remove-dialog .primary-button').click();true");
            awaitJavascript(web, "document.querySelectorAll('#favorite-channels .channel-card').length", "0");
            evaluate(web, "document.getElementById('search-channels').click();true");
            awaitJavascript(web, "document.querySelectorAll('.channel-search-result[data-id=\"51\"]').length", "1");
            evaluate(web, "document.querySelector('.channel-search-result[data-id=\"51\"]').click();document.getElementById('close-channel-search').click();document.getElementById('open-settings').click();document.getElementById('settings-advanced').click();const placement=document.getElementById('settings-search-placement');placement.value='player';placement.dispatchEvent(new Event('change',{bubbles:true}));document.getElementById('close-settings').click();true");
            awaitJavascript(web, "document.querySelector('.feed-control').hidden", "false");
            assertEquals("The placement setting moves the existing Search button to player metadata", "true", evaluate(web, "document.getElementById('search-channels').parentElement.id==='player-search'&&document.getElementById('lineup-search').hidden"));
            activity = recreateActivity(activity);
            web = awaitPlayer(activity);
            awaitJavascript(web, "document.querySelectorAll('#favorite-channels .channel-card[data-id=\"51\"]').length", "1");
            assertEquals("Saved Favorites and Advanced preference survive a new document", "true", evaluate(web, "JSON.parse(localStorage.getItem('charliflix:favorites:v1')).ids.join(',')==='51'&&window.CharliflixSettings.isAdvancedEnabled()"));
            assertEquals("Search placement survives Activity recreation and is applied", "true", evaluate(web, "window.CharliflixSettings.getSearchPlacement()==='player'&&document.getElementById('search-channels').parentElement.id==='player-search'&&document.querySelectorAll('#search-channels').length===1"));
            evaluate(web, "document.querySelector('#favorite-channels .channel-card[data-id=\"51\"]').dispatchEvent(new Event('contextmenu',{bubbles:true,cancelable:true}));document.querySelector('#favorite-remove-dialog .primary-button').click();true");
            awaitJavascript(web, "document.querySelectorAll('#favorite-channels .channel-card').length", "0");
            activity = recreateActivity(activity);
            web = awaitPlayer(activity);
            assertEquals("Intentionally empty Favorites is not seeded again", "true", evaluate(web, "document.querySelectorAll('#favorite-channels .channel-card').length===0&&JSON.parse(localStorage.getItem('charliflix:favorites:v1')).ids.length===0&&document.querySelectorAll('#network-channels .channel-card').length===5"));
            assertEquals("The search and recreation checks do not start video", "true", evaluate(web, "document.getElementById('video').paused&&!document.getElementById('video').getAttribute('src')"));
        } finally {
            if (activity != null && !activity.isDestroyed()) {
                WebView current = awaitPlayer(activity);
                evaluate(current, restoreStorageScript(saved, "favorites", "charliflix:favorites:v1") + restoreStorageScript(saved, "advanced", "charliflix:advanced-settings:v1") + restoreStorageScript(saved, "searchPlacement", "charliflix:search-placement:v1") + "true");
                finishAndWait(activity);
            }
        }
    }

    public void testAdultSwimControlsPreferenceIsIndependentAndDoesNotResizeOrTune() throws Exception {
        Instrumentation instrumentation = getInstrumentation();
        Context context = instrumentation.getTargetContext();
        Intent launch = new Intent().setClassName(context.getPackageName(), MainActivity.class.getName()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        Activity activity = null;
        JSONObject saved = null;
        try {
            activity = instrumentation.startActivitySync(launch);
            WebView web = awaitPlayer(activity);
            saved = new JSONObject(new JSONArray("[" + evaluate(web, "JSON.stringify({archive:localStorage.getItem('charliflix:adult-swim-controls:v1'),advanced:localStorage.getItem('charliflix:advanced-settings:v1'),channel:localStorage.getItem('channel-room:last-channel'),theater:localStorage.getItem('channel-room:theater')})") + "]").getString(0));
            // A missing archive preference must default off even when generic
            // Advanced is on. Selecting the saved idle channel never tunes it.
            evaluate(web, "localStorage.removeItem('charliflix:adult-swim-controls:v1');localStorage.setItem('charliflix:advanced-settings:v1','true');localStorage.setItem('channel-room:last-channel','1054');localStorage.setItem('channel-room:theater','false');true");
            activity = recreateActivity(activity);
            web = awaitPlayer(activity);
            awaitJavascript(web, "document.getElementById('now-title').textContent==='Adult Swim Archive'", "true");
            AtomicInteger blockRequests = new AtomicInteger();
            installArchiveBlocksFixture(web, blockRequests);
            evaluate(web, "document.getElementById('open-settings').click();true");
            assertEquals("The separately labelled archive setting defaults off without a saved key", "true", evaluate(web, "document.querySelector('label[for=\"settings-advanced-adult-swim\"] strong').textContent==='Advanced Adult Swim Playback Controls'&&!document.getElementById('settings-advanced-adult-swim').checked&&!window.CharliflixSettings.isAdvancedAdultSwimEnabled()&&window.CharliflixSettings.isAdvancedEnabled()&&localStorage.getItem('charliflix:adult-swim-controls:v1')===null"));
            evaluate(web, "document.getElementById('close-settings').click();true");
            assertEquals("Default-off archive controls and chooser are hidden", "true", evaluate(web, "document.getElementById('archive-controls').hidden&&getComputedStyle(document.getElementById('archive-controls')).display==='none'&&!document.getElementById('archive-blocks-dialog').open"));
            awaitStablePlayerLayout(web);
            captureArchiveSettingsGeometry(web);
            evaluate(web, "document.getElementById('open-settings').click();document.getElementById('settings-advanced-adult-swim').click();document.getElementById('close-settings').click();true");
            awaitStablePlayerLayout(web);
            assertEquals("Enabling archive controls persists independently and keeps seeking unavailable without media", "true", evaluate(web, "window.CharliflixSettings.isAdvancedAdultSwimEnabled()&&window.CharliflixSettings.isAdvancedEnabled()&&localStorage.getItem('charliflix:adult-swim-controls:v1')==='true'&&!document.getElementById('archive-controls').hidden&&getComputedStyle(document.getElementById('archive-controls')).position==='absolute'&&document.getElementById('archive-scrubber').disabled"));
            assertArchiveSettingsGeometry(web);
            assertEquals("Enabling idle archive controls does not fetch the block catalog", 0, blockRequests.get());
            evaluate(web, "document.getElementById('open-settings').click();document.getElementById('settings-advanced').click();document.getElementById('close-settings').click();true");
            assertEquals("Generic Advanced can be disabled without disabling archive controls", "true", evaluate(web, "!window.CharliflixSettings.isAdvancedEnabled()&&window.CharliflixSettings.isAdvancedAdultSwimEnabled()&&!document.getElementById('archive-controls').hidden"));
            activity = recreateActivity(activity);
            web = awaitPlayer(activity);
            awaitJavascript(web, "document.getElementById('now-title').textContent==='Adult Swim Archive'&&!document.getElementById('archive-controls').hidden", "true");
            assertEquals("Activity recreation preserves the separate archive opt-in and generic opt-out", "true", evaluate(web, "window.CharliflixSettings.isAdvancedAdultSwimEnabled()&&!window.CharliflixSettings.isAdvancedEnabled()&&document.getElementById('settings-advanced-adult-swim').checked&&!document.getElementById('settings-advanced').checked&&localStorage.getItem('charliflix:adult-swim-controls:v1')==='true'&&localStorage.getItem('charliflix:advanced-settings:v1')==='false'"));
            AtomicInteger recreatedRequests = new AtomicInteger();
            installArchiveBlocksFixture(web, recreatedRequests);
            // Reload under the metadata interceptor so the complete saved-on
            // startup, rather than only its settled document, is observed.
            instrumentation.runOnMainSync(web::reload);
            web = awaitPlayer(activity);
            awaitJavascript(web, "document.getElementById('now-title').textContent==='Adult Swim Archive'&&!document.getElementById('archive-controls').hidden", "true");
            awaitStablePlayerLayout(web);
            captureArchiveSettingsGeometry(web);
            assertEquals("Recreated idle archive controls have not requested the block catalog", 0, recreatedRequests.get());
            // Only the loopback metadata endpoint is stubbed. Open the actual
            // chooser, but never select its row or assign a video source.
            evaluate(web, "document.getElementById('archive-browse').click();true");
            awaitJavascript(web, "document.getElementById('archive-blocks-dialog').open&&document.querySelectorAll('#archive-blocks-results .archive-block').length===1", "true");
            assertEquals("Browse performs one controlled metadata request", 1, recreatedRequests.get());
            // Exercise the preference callback with an already-open chooser;
            // the real Settings module and checkbox own the state change.
            evaluate(web, "window.CharliflixSettings.open();document.getElementById('settings-advanced-adult-swim').click();document.getElementById('close-settings').click();true");
            awaitStablePlayerLayout(web);
            assertEquals("Opting out hides the overlay and dismisses its open chooser", "true", evaluate(web, "!window.CharliflixSettings.isAdvancedAdultSwimEnabled()&&!window.CharliflixSettings.isAdvancedEnabled()&&localStorage.getItem('charliflix:adult-swim-controls:v1')==='false'&&document.getElementById('archive-controls').hidden&&getComputedStyle(document.getElementById('archive-controls')).display==='none'&&!document.getElementById('archive-blocks-dialog').open"));
            assertArchiveSettingsGeometry(web);
            assertEquals("Settings, recreation and metadata browsing never tune or start media", "true", evaluate(web, "document.getElementById('video').paused&&!document.getElementById('video').getAttribute('src')&&!document.getElementById('video').currentSrc&&!document.getElementById('video').querySelector('source')&&document.getElementById('idle-slate').hidden===false"));
        } finally {
            if (activity != null && !activity.isDestroyed()) {
                try {
                    if (saved != null) {
                        WebView current = awaitPlayer(activity);
                        evaluate(current, restoreStorageScript(saved, "archive", "charliflix:adult-swim-controls:v1") + restoreStorageScript(saved, "advanced", "charliflix:advanced-settings:v1") + restoreStorageScript(saved, "channel", "channel-room:last-channel") + restoreStorageScript(saved, "theater", "channel-room:theater") + "true");
                    }
                } finally { finishAndWait(activity); }
            }
        }
    }

    private void captureArchiveSettingsGeometry(WebView web) throws Exception {
        evaluate(web, "window.charliflixArchiveSettingsGeometry=['#screen','#video','.stage','.player-controls'].map(selector=>{const r=document.querySelector(selector).getBoundingClientRect();return {selector,x:r.x,y:r.y,width:r.width,height:r.height}});true");
    }

    private void assertArchiveSettingsGeometry(WebView web) throws Exception {
        assertEquals("Archive controls overlay leaves the video, stage and toolbar geometry unchanged", "true", evaluate(web, "window.charliflixArchiveSettingsGeometry.every(before=>{const after=document.querySelector(before.selector).getBoundingClientRect();return ['x','y','width','height'].every(key=>Math.abs(after[key]-before[key])<1)})"));
    }

    private void installArchiveBlocksFixture(WebView web, AtomicInteger requests) {
        getInstrumentation().runOnMainSync(() -> {
            WebViewClient original = web.getWebViewClient();
            web.setWebViewClient(new WebViewClient() {
                @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) { return original.shouldOverrideUrlLoading(view, request); }
                @Override public void onPageFinished(WebView view, String url) { original.onPageFinished(view, url); }
                @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                    if ("127.0.0.1".equals(request.getUrl().getHost()) && "/api/channels/1054/blocks".equals(request.getUrl().getPath())) {
                        requests.incrementAndGet();
                        String json = "{\"blocks\":[{\"id\":\"aaaaaaaaaaaaaaaaaaaaaaaa\",\"title\":\"Local archive metadata fixture\",\"description\":\"Never selected for playback\",\"year\":2006,\"duration\":3600}],\"nextCursor\":null,\"total\":1,\"revision\":\"native-smoke\"}";
                        return new WebResourceResponse("application/json", "UTF-8", new ByteArrayInputStream(json.getBytes(StandardCharsets.UTF_8)));
                    }
                    return original.shouldInterceptRequest(view, request);
                }
            });
        });
    }

    private String restoreStorageScript(JSONObject saved, String field, String key) throws Exception {
        return saved.isNull(field) ? "localStorage.removeItem(" + JSONObject.quote(key) + ");" : "localStorage.setItem(" + JSONObject.quote(key) + "," + JSONObject.quote(saved.getString(field)) + ");";
    }

    private Activity recreateActivity(Activity activity) throws Exception {
        Instrumentation instrumentation = getInstrumentation();
        Instrumentation.ActivityMonitor monitor = instrumentation.addMonitor(MainActivity.class.getName(), null, false);
        instrumentation.runOnMainSync(activity::recreate);
        Activity recreated = instrumentation.waitForMonitorWithTimeout(monitor, 10000);
        instrumentation.removeMonitor(monitor);
        assertNotNull("Activity recreated with persistent device preferences", recreated);
        return recreated;
    }

    private void installSearchFixture(WebView web, AtomicReference<String> latestRequest) {
        getInstrumentation().runOnMainSync(() -> {
            WebViewClient original = web.getWebViewClient();
            web.setWebViewClient(new WebViewClient() {
                @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) { return original.shouldOverrideUrlLoading(view, request); }
                @Override public void onPageFinished(WebView view, String url) { original.onPageFinished(view, url); }
                @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                    if ("127.0.0.1".equals(request.getUrl().getHost()) && "/api/catalog/channels".equals(request.getUrl().getPath())) {
                        latestRequest.set(request.getUrl().toString());
                        long now = System.currentTimeMillis();
                        String json = "{\"channels\":[{\"id\":\"51\",\"name\":\"Fixture ABC\",\"enabled\":true,\"feeds\":[],\"matchedProgrammes\":[{\"title\":\"Fixture Show\",\"subtitle\":\"Fixture Episode\",\"episode\":\"S01E01\",\"start\":" + (now - 60000) + ",\"end\":" + (now + 60000) + "}]}],\"nextCursor\":null,\"total\":1}";
                        return new WebResourceResponse("application/json", "UTF-8", new ByteArrayInputStream(json.getBytes(StandardCharsets.UTF_8)));
                    }
                    return original.shouldInterceptRequest(view, request);
                }
            });
        });
    }

    private void installLayoutGuideFixture(WebView web) {
        getInstrumentation().runOnMainSync(() -> {
            WebViewClient original = web.getWebViewClient();
            web.setWebViewClient(new WebViewClient() {
                @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) { return original.shouldOverrideUrlLoading(view, request); }
                @Override public void onPageFinished(WebView view, String url) { original.onPageFinished(view, url); }
                @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                    if ("127.0.0.1".equals(request.getUrl().getHost()) && "/api/guide".equals(request.getUrl().getPath())) {
                        try {
                            long now = System.currentTimeMillis();
                            JSONArray channels = new JSONArray();
                            String ids = request.getUrl().getQueryParameter("ids");
                            for (String id : (ids == null ? "339,1054,310,317,298,303,51,52,53,54,300" : ids).split(",")) {
                                JSONObject programme = new JSONObject().put("id", id + ":smoke").put("channelId", id).put("start", now - 3600000).put("end", now + 3600000)
                                        .put("title", "The Extremely Long Television Show Name And Its Special Anniversary Presentation")
                                        .put("subtitle", "A Very Long Episode Name That Needs Its Own Scrolling Text Row").put("episode", "S12E24");
                                channels.put(new JSONObject().put("id", id).put("status", "ready").put("programmes", new JSONArray().put(programme)));
                            }
                            String json = new JSONObject().put("status", "ready").put("from", now - 3600000).put("until", now + 3600000).put("channels", channels).toString();
                            return new WebResourceResponse("application/json", "UTF-8", new ByteArrayInputStream(json.getBytes(StandardCharsets.UTF_8)));
                        } catch (org.json.JSONException invalid) { throw new AssertionError("Invalid local layout guide fixture", invalid); }
                    }
                    return original.shouldInterceptRequest(view, request);
                }
            });
        });
    }

    public void testViewingStatsRealModuleUiAndActivityRecreation() throws Exception {
        Instrumentation instrumentation = getInstrumentation();
        Context context = instrumentation.getTargetContext();
        java.util.regex.Matcher sizes = java.util.regex.Pattern.compile("(?:Physical|Override) size: (\\d+x\\d+)").matcher(shell("wm size"));
        String originalSize = null;
        while (sizes.find()) originalSize = sizes.group(1);
        assertNotNull("Original display geometry available for the optional info fixture", originalSize);
        Intent launch = new Intent().setClassName(context.getPackageName(), MainActivity.class.getName()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        Activity activity = instrumentation.startActivitySync(launch);
        WebView web = awaitPlayer(activity);
        awaitJavascript(web, "!!window.CharliflixStats?.store&&!!window.CharliflixStatsUI", "true");
        evaluate(web, "window.CharliflixStats.tracker.reset();window.CharliflixHistory.flush();true");
        JSONObject saved = new JSONObject(new JSONArray("[" + evaluate(web, "JSON.stringify({stats:localStorage.getItem('charliflix:viewing-stats:v1'),history:localStorage.getItem('charliflix:watch-history:v1')})") + "]").getString(0));
        try {
            assertEquals("Idle copy presents the title, Watch action and invitation in order", "true", evaluate(web,
                    "document.getElementById('welcome-title').textContent==='Your next watch'&&[...document.getElementById('idle-slate').children].map(node=>node.id).join(',')==='welcome-title,start-watching,welcome-detail'&&document.getElementById('welcome-detail').textContent.endsWith('is just a click away.')"));
            assertEquals("The retained player info strip is disabled by default", "true", evaluate(web, "document.documentElement.dataset.playerInfo==='false'&&getComputedStyle(document.querySelector('.under-player')).display==='none'"));
            // The short handheld layout intentionally hides this optional
            // strip independently of its feature flag. Verify enabled markup
            // in a supported larger viewport, then restore the phone fixture.
            shell("wm size 1440x1080");
            awaitJavascript(web, "innerWidth>780", "true");
            evaluate(web, "document.documentElement.dataset.playerInfo='true';true");
            awaitStablePlayerLayout(web);
            assertEquals("The optional player info strip still renders with centered alignment", "true", evaluate(web, "getComputedStyle(document.querySelector('.under-player')).display!=='none'&&getComputedStyle(document.querySelector('.under-player')).alignItems==='center'"));
            evaluate(web, "document.documentElement.dataset.playerInfo='false';window.CharliflixStats.store.clear();window.CharliflixStats.tracker.reset();true");
            shell("wm size " + originalSize);
            awaitStablePlayerLayout(web);
            // Exercise the actual statistics module with controlled advancing
            // samples. These four seconds are fixture data, not real playback.
            // All timestamps stay inside the store's five-second clock bound.
            assertEquals("The real tracker counts advancing channel/show time and flushes it", "true", evaluate(web,
                    "(()=>{const stats=window.CharliflixStats,base=Date.now()+50,sample=(id,name,title,position,time,generation)=>stats.tracker.sample({channelId:id,channelName:name,programme:{title},position,time:base+time,generation,playing:true,stalled:false,seeking:false});for(let step=0;step<=3;step++)sample('339','Smoke Channel A','Smoke Show A',step,step*1000,'android-a');sample('310','Smoke Channel B','Smoke Show B',0,3000,'android-b');sample('310','Smoke Channel B','Smoke Show B',1,4000,'android-b');const flushed=stats.tracker.flush(),saved=stats.store.getSnapshot();return flushed.ok&&saved.totalWatchMs===4000&&saved.channels[0].id==='339'&&saved.channels[0].watchMs===3000&&saved.channels[1].id==='310'&&saved.channels[1].watchMs===1000&&saved.shows[0].title==='Smoke Show A'&&saved.shows[0].watchMs===3000})()"));
            evaluate(web, "document.getElementById('open-settings').click();document.getElementById('settings-see-stats').click();true");
            awaitJavascript(web, "document.getElementById('viewing-stats-dialog').open", "true");
            assertStatsFixtureUi(web);
            instrumentation.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK);
            awaitJavascript(web, "document.getElementById('viewing-stats-dialog').open", "false");
            assertEquals("Android Back closes Stats before its underlying Settings dialog", "true", evaluate(web, "document.getElementById('settings-dialog').open"));
            evaluate(web, "document.getElementById('close-settings').click();true");
            activity = recreateActivity(activity);
            web = awaitPlayer(activity);
            assertEquals("Viewing totals and ranking survive Activity recreation", "true", evaluate(web, "(()=>{const data=window.CharliflixStats.store.getSnapshot();return data.totalWatchMs===4000&&data.channels[0].id==='339'&&data.channels[0].watchMs===3000&&data.shows[0].title==='Smoke Show A'})()"));
            evaluate(web, "document.getElementById('open-settings').click();document.getElementById('settings-see-stats').click();true");
            assertStatsFixtureUi(web);
            assertEquals("The Stats fixture never starts a TV feed", "true", evaluate(web, "document.getElementById('video').paused&&!document.getElementById('video').getAttribute('src')"));
            JSONArray historyAfter = new JSONArray("[" + evaluate(web, "localStorage.getItem('charliflix:watch-history:v1')") + "]");
            assertEquals("Stats collection leaves watched-episode history unchanged", saved.isNull("history") ? null : saved.getString("history"), historyAfter.isNull(0) ? null : historyAfter.getString(0));
        } finally {
            try {
                if (activity != null && !activity.isDestroyed()) {
                    evaluate(web, "document.documentElement.dataset.playerInfo='false';window.CharliflixStats.tracker.reset();window.CharliflixHistory.flush();" + restoreStorageScript(saved, "stats", "charliflix:viewing-stats:v1") + restoreStorageScript(saved, "history", "charliflix:watch-history:v1") + "window.CharliflixStats.store.refresh();window.CharliflixHistory.refresh();true");
                    finishAndWait(activity);
                }
            } finally { shell("wm size " + originalSize); }
        }
    }

    private void assertStatsFixtureUi(WebView web) throws Exception {
        assertEquals("Stats displays the saved total and ranked channel/show durations", "true", evaluate(web,
                "(()=>{const channelRows=[...document.querySelectorAll('#stats-channels li')].map(row=>row.textContent),showRows=[...document.querySelectorAll('#stats-shows li')].map(row=>row.textContent);return document.getElementById('stats-total').textContent==='4s'&&channelRows.length===2&&channelRows[0].includes('Smoke Channel A')&&channelRows[0].includes('3s')&&channelRows[1].includes('Smoke Channel B')&&channelRows[1].includes('1s')&&showRows.length===2&&showRows[0].includes('Smoke Show A')&&showRows[0].includes('3s')&&showRows[1].includes('Smoke Show B')&&showRows[1].includes('1s')})()"));
    }

    public void testEmbeddedBackendAndActivityRecreation() throws Exception {
        Instrumentation instrumentation = getInstrumentation();
        Context context = instrumentation.getTargetContext();
        Intent launch = new Intent().setClassName(context.getPackageName(), MainActivity.class.getName());
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        Activity activity = instrumentation.startActivitySync(launch);
        File readyFile = new File(context.getFilesDir(), "runtime/ready.json");
        JSONObject ready = awaitReady(readyFile);
        String origin = ready.getString("origin");
        URI uri = new URI(origin);
        assertEquals("http", uri.getScheme());
        assertEquals("127.0.0.1", uri.getHost());
        assertTrue(uri.getPort() >= 1024 && uri.getPort() <= 65535);
        assertEquals(BuildConfig.VERSION_NAME, ready.getString("version"));
        JSONObject health = new JSONObject(get(origin + "/api/health"));
        assertEquals("channel-room", health.getString("application"));
        assertEquals(BuildConfig.VERSION_NAME, health.getString("version"));
        assertTrue(health.getLong("pid") > 0);
        JSONObject channels = new JSONObject(get(origin + "/api/channels"));
        assertTrue(channels.getJSONArray("channels").length() >= 10);
        assertTrue(get(origin + "/app.js").contains("charliflixBack"));
        WebView web = awaitPlayer(activity);
        AtomicReference<Boolean> secure = new AtomicReference<>(false);
        instrumentation.runOnMainSync(() -> secure.set(!web.getSettings().getAllowFileAccess()
                && !web.getSettings().getAllowContentAccess()
                && !web.getSettings().getJavaScriptCanOpenWindowsAutomatically()));
        assertTrue("WebView access controls are enabled", secure.get());
        assertEquals("\"127.0.0.1\"", evaluate(web, "location.hostname"));
        saveUiEvidence(context, web);
        assertEquals("Theme and watched history save before recreation", "true", evaluate(web,
                "window.CharliflixSettings.setTheme('purple')&&window.CharliflixHistory.setWatched({title:'Fixture Show',subtitle:'Fixture Episode',episode:'S01E01'}).ok"));

        Instrumentation.ActivityMonitor monitor = instrumentation.addMonitor(MainActivity.class.getName(), null, false);
        Activity original = activity;
        instrumentation.runOnMainSync(original::recreate);
        Activity recreated = instrumentation.waitForMonitorWithTimeout(monitor, 10000);
        instrumentation.removeMonitor(monitor);
        assertNotNull("Activity recreated", recreated);
        WebView recreatedWeb = awaitPlayer(recreated);
        assertEquals("Theme selection survives Activity recreation", "\"purple\"", evaluate(recreatedWeb, "window.CharliflixSettings.getTheme()"));
        assertEquals("The saved theme is applied to the replacement document", "\"purple\"", evaluate(recreatedWeb, "document.documentElement.dataset.theme"));
        assertEquals("Watched history survives Activity recreation", "true", evaluate(recreatedWeb,
                "window.CharliflixHistory.isWatched({title:'Fixture Show',subtitle:'Fixture Episode',episode:'S01E01'})"));
        evaluate(recreatedWeb, "setTimeout(()=>document.body.dataset.charliflixSmokeTimer='fired',25);true");
        long timerDeadline = android.os.SystemClock.elapsedRealtime() + 3000;
        String timerState;
        do {
            timerState = evaluate(recreatedWeb, "document.body.dataset.charliflixSmokeTimer||''");
            if ("\"fired\"".equals(timerState)) break;
            Thread.sleep(50);
        } while (android.os.SystemClock.elapsedRealtime() < timerDeadline);
        assertEquals("Activity recreation resumes process-wide WebView timers", "\"fired\"", timerState);
        JSONObject after = new JSONObject(get(origin + "/api/health"));
        assertEquals("Recreation reuses the same backend process", health.getLong("pid"), after.getLong("pid"));
        assertEquals("Recreation preserves the origin and preferences", origin, awaitReady(readyFile).getString("origin"));
        assertEquals("Test restores the default theme and clean fixture history", "true", evaluate(recreatedWeb,
                "window.CharliflixSettings.setTheme('teal')&&window.CharliflixHistory.clear().ok"));
        finishAndWait(recreated);
    }

    private void finishAndWait(Activity activity) throws Exception {
        getInstrumentation().runOnMainSync(activity::finish);
        long deadline = android.os.SystemClock.elapsedRealtime() + 5000;
        do {
            AtomicReference<Boolean> destroyed = new AtomicReference<>();
            getInstrumentation().runOnMainSync(() -> destroyed.set(activity.isDestroyed()));
            if (destroyed.get()) { getInstrumentation().waitForIdleSync(); return; }
            Thread.sleep(50);
        } while (android.os.SystemClock.elapsedRealtime() < deadline);
        fail("Activity did not finish before the next test launch");
    }

    private JSONObject awaitReady(File file) throws Exception {
        long deadline = android.os.SystemClock.elapsedRealtime() + 45000;
        while (android.os.SystemClock.elapsedRealtime() < deadline) {
            if (file.isFile() && file.length() > 0 && file.length() <= 4096) {
                JSONObject ready = new JSONObject(new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
                if (BuildConfig.VERSION_NAME.equals(ready.optString("version"))) {
                    try { get(ready.getString("origin") + "/api/health"); return ready; } catch (Exception notYet) { }
                }
            }
            Thread.sleep(150);
        }
        throw new AssertionError("Embedded runtime did not become ready");
    }

    private WebView awaitPlayer(Activity activity) throws Exception {
        long deadline = android.os.SystemClock.elapsedRealtime() + 20000;
        String lastState = "no WebView";
        while (android.os.SystemClock.elapsedRealtime() < deadline) {
            AtomicReference<WebView> current = new AtomicReference<>();
            getInstrumentation().runOnMainSync(() -> current.set(findWebView(activity.findViewById(android.R.id.content))));
            WebView web = current.get();
            if (web != null) {
                // Empty Favorites is intentional and persists across launches;
                // readiness cannot depend on the old fixed eleven-card lineup.
                String ready = evaluate(web, "!!window.CharliflixPlayerControls&&!!window.CharliflixSettings&&!!document.querySelector('#network-channels .channel-card[data-mainlineup=\"true\"]')&&!document.getElementById('open-guide').disabled");
                lastState = ready;
                if ("true".equals(ready)) return web;
            }
            Thread.sleep(150);
        }
        throw new AssertionError("Real player UI did not initialize (last ready=" + lastState
                + ", finishing=" + activity.isFinishing() + ", destroyed=" + activity.isDestroyed() + ")");
    }

    private String evaluate(WebView web, String script) throws Exception {
        CountDownLatch done = new CountDownLatch(1);
        AtomicReference<String> value = new AtomicReference<>();
        StackTraceElement[] caller = new Throwable().getStackTrace();
        getInstrumentation().runOnMainSync(() -> web.evaluateJavascript(script, result -> { value.set(result); done.countDown(); }));
        if (!done.await(5, TimeUnit.SECONDS)) failNativeTimeout("WebView script callback timed out", caller);
        return value.get();
    }

    private void failNativeTimeout(String reason, StackTraceElement[] caller) {
        StringBuilder context = new StringBuilder(reason);
        for (StackTraceElement frame : caller) {
            if (frame.getClassName().equals(PlayerSmokeTest.class.getName())) context.append(" at ").append(frame.getMethodName()).append(':').append(frame.getLineNumber());
        }
        // Method names, line numbers and thread stacks contain no evaluated
        // scripts, stored preferences, media addresses or credential values.
        StringBuilder mainStack = new StringBuilder("Android main thread state=").append(Looper.getMainLooper().getThread().getState());
        StackTraceElement[] frames = Looper.getMainLooper().getThread().getStackTrace();
        for (int index = 0; index < Math.min(frames.length, 24); index++) mainStack.append("\n  at ").append(frames[index]);
        Log.e("CharliflixSmoke", context.toString());
        Log.e("CharliflixSmoke", mainStack.toString());
        fail(context.toString());
    }

    private void saveUiEvidence(Context context, WebView web) throws Exception {
        String result = evaluate(web, "JSON.stringify({width:innerWidth,height:innerHeight,documentHeight:document.documentElement.scrollHeight,channels:document.querySelectorAll('.channel-card').length,videoPaused:document.querySelector('video').paused,userAgent:navigator.userAgent})");
        String json = new JSONArray("[" + result + "]").getString(0);
        JSONObject layout = new JSONObject(json);
        assertTrue("The channel list must not stretch the whole window", layout.getInt("documentHeight") <= layout.getInt("height") + 2);
        assertTrue("Smoke test does not start an upstream stream", layout.getBoolean("videoPaused"));
        File directory = context.getExternalFilesDir(null);
        assertNotNull("Test evidence directory available", directory);
        Files.write(new File(directory, "charliflix-android-smoke.json").toPath(), json.getBytes(StandardCharsets.UTF_8));
        Bitmap screenshot = stableScreenshot(context, web);
        try (FileOutputStream output = new FileOutputStream(new File(directory, "charliflix-android-smoke.png"))) {
            assertTrue("Android screenshot saved", screenshot.compress(Bitmap.CompressFormat.PNG, 100, output));
        } finally { screenshot.recycle(); }
    }

    private static WebView findWebView(View view) {
        if (view instanceof WebView) return (WebView) view;
        if (view instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) view;
            for (int i = 0; i < group.getChildCount(); i++) {
                WebView found = findWebView(group.getChildAt(i));
                if (found != null) return found;
            }
        }
        return null;
    }

    private static String get(String value) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(value).openConnection();
        connection.setConnectTimeout(3000);
        connection.setReadTimeout(3000);
        connection.setInstanceFollowRedirects(false);
        try {
            if (connection.getResponseCode() != 200) throw new AssertionError("Local request failed");
            try (InputStream input = connection.getInputStream(); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                byte[] bytes = new byte[8192];
                int length;
                while ((length = input.read(bytes)) != -1) {
                    if (output.size() + length > 2 * 1024 * 1024) throw new AssertionError("Local response too large");
                    output.write(bytes, 0, length);
                }
                return new String(output.toByteArray(), StandardCharsets.UTF_8);
            }
        } finally { connection.disconnect(); }
    }
}
