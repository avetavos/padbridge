// macOS: keeps the keys for the game while it fills the screen. The system stops answering to its shortcuts, so Cmd+Tab
// and the like come to the window as keys. None of this needs a permission, which watching every key would.
#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>
#include <IOKit/hidsystem/IOHIDLib.h>
#include <IOKit/hidsystem/IOHIDParameter.h>
#include <node_api.h>

// Apple does not document these two. macOS undoes the mode itself when the program ends, even by a crash.
extern int CGSMainConnectionID(void);
extern CGError CGSSetGlobalHotKeyOperatingMode(int connection, int mode);

static id monitor;
static bool capsBefore;
static io_connect_t keyboard;

static void setCaps(bool on) { IOHIDSetModifierLockState(keyboard, kIOHIDCapsLockState, on); }

/** Each key on its way to the app. */
static NSEvent *seen(NSEvent *event) {
    unsigned short key = event.keyCode;
    if (event.type == NSEventTypeFlagsChanged) {
        // Cmd has no use in the game, and the page lets go of every key when it comes up.
        if (key == kVK_Command || key == kVK_RightCommand) return nil;
        if (key != kVK_CapsLock) return event;
        // Its light is on before anybody sees the key. Off again at once, so that each press is a key-down for the page.
        if (!(event.modifierFlags & NSEventModifierFlagCapsLock)) return nil;
        setCaps(false);
        return event;
    }
    // A key held beside another makes it a shortcut: of the menu, as Cmd+Q, or of macOS, as Ctrl+Space, which the browser
    // then leaves out even while macOS does nothing with it. In the game they are two keys.
    NSEventModifierFlags beside = NSEventModifierFlagControl | NSEventModifierFlagOption | NSEventModifierFlagCommand;
    if (key != kVK_Escape && !(event.modifierFlags & beside)) return event;
    // The browser gives the mouse back when it sees Escape. It goes by the name of a key and the page by its place, so
    // this one goes as F24: no keyboard of a Mac has it, and Chromium knows it. A name it does not know it looks up.
    unichar other = NSF24FunctionKey;
    NSString *name = key == kVK_Escape ? [NSString stringWithCharacters:&other length:1] : event.charactersIgnoringModifiers;
    return [NSEvent keyEventWithType:event.type location:event.locationInWindow modifierFlags:event.modifierFlags & ~beside
        timestamp:event.timestamp windowNumber:event.windowNumber context:nil characters:name
        charactersIgnoringModifiers:name isARepeat:event.isARepeat keyCode:key];
}

static void stop(void *unused) {
    if (!monitor) return;
    CGSSetGlobalHotKeyOperatingMode(CGSMainConnectionID(), 0);
    [NSEvent removeMonitor:monitor];
    monitor = nil;
    setCaps(capsBefore);
}

static void start(void) {
    if (CGSSetGlobalHotKeyOperatingMode(CGSMainConnectionID(), 1) != kCGErrorSuccess) return;
    NSEventMask keys = NSEventMaskKeyDown | NSEventMaskKeyUp | NSEventMaskFlagsChanged;
    monitor = [NSEvent addLocalMonitorForEventsMatchingMask:keys handler:^(NSEvent *event) { return seen(event); }];
    capsBefore = false;
    IOHIDGetModifierLockState(keyboard, kIOHIDCapsLockState, &capsBefore);
    setCaps(false);
}

/** take(the handle of the window, or null to give the keys back): whether they are taken now. */
static napi_value take(napi_env env, napi_callback_info info) {
    size_t count = 1;
    napi_value arg, state;
    bool given = false;
    napi_get_cb_info(env, info, &count, &arg, NULL, NULL);
    if (count) napi_is_buffer(env, arg, &given);
    if (!given) stop(NULL);
    else if (!monitor) start();
    napi_get_boolean(env, monitor != nil, &state);
    return state;
}

static napi_value init(napi_env env, napi_value exports) {
    napi_value fn;
    IOServiceOpen(IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching(kIOHIDSystemClass)),
        mach_task_self(), kIOHIDParamConnectType, &keyboard);
    napi_add_env_cleanup_hook(env, stop, NULL);
    napi_create_function(env, "take", NAPI_AUTO_LENGTH, take, NULL, &fn);
    napi_set_named_property(env, exports, "take", fn);
    return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
