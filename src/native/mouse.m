#import <AppKit/AppKit.h>
#include <node_api.h>

// This addon is only loaded by the main process. Preserve an existing AppKit
// preference across repeated activation, focus changes and a normal shutdown.
static BOOL controlling;
static BOOL prior;

static void restore(void *unused) {
    if (!controlling) return;
    NSEvent.mouseCoalescingEnabled = prior;
    controlling = NO;
}

static napi_value setUncoalesced(napi_env env, napi_callback_info info) {
    size_t count = 1;
    napi_value arg, state;
    bool enabled;
    if (napi_get_cb_info(env, info, &count, &arg, NULL, NULL) != napi_ok ||
        !count || napi_get_value_bool(env, arg, &enabled) != napi_ok) {
        napi_throw_type_error(env, NULL, "Expected a boolean");
        return NULL;
    }
    if (enabled && !controlling) {
        prior = NSEvent.isMouseCoalescingEnabled;
        NSEvent.mouseCoalescingEnabled = NO;
        controlling = YES;
    } else if (!enabled) {
        restore(NULL);
    }
    napi_get_boolean(env, !NSEvent.isMouseCoalescingEnabled, &state);
    return state;
}

static napi_value init(napi_env env, napi_value exports) {
    napi_value fn;
    napi_add_env_cleanup_hook(env, restore, NULL);
    napi_create_function(env, "setUncoalesced", NAPI_AUTO_LENGTH, setUncoalesced, NULL, &fn);
    napi_set_named_property(env, exports, "setUncoalesced", fn);
    return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
