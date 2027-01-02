// Windows: keeps the keys for the game while it fills the screen. A hook sees each key before Windows does, so
// nothing lights up, opens or switches, and the window of the game gets the key as a message instead.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <node_api.h>
#include <string.h>

static HANDLE thread;
static DWORD threadId;
static HWND window;
static BOOL hooked;
static BYTE down[256];

// Windows itself counts five presses of Shift, and asks in a window over the game. Microsoft has games turn these
// shortcuts off for the time being, and leave alone what the player uses. All three have the same flags.
static struct { UINT get, set, size; BOOL off; DWORD before[6]; } aids[] = {
    { SPI_GETSTICKYKEYS, SPI_SETSTICKYKEYS, sizeof(STICKYKEYS) },
    { SPI_GETTOGGLEKEYS, SPI_SETTOGGLEKEYS, sizeof(TOGGLEKEYS) },
    { SPI_GETFILTERKEYS, SPI_SETFILTERKEYS, sizeof(FILTERKEYS) },
};

static void setAids(BOOL playing) {
    for (int i = 0; i < 3; i++) {
        DWORD now[6];
        if (playing) {
            aids[i].before[0] = aids[i].size;
            aids[i].off = SystemParametersInfoW(aids[i].get, aids[i].size, aids[i].before, 0) && !(aids[i].before[1] & SKF_STICKYKEYSON);
        }
        if (!aids[i].off) continue;
        memcpy(now, aids[i].before, sizeof now);
        if (playing) now[1] &= ~(DWORD)(SKF_HOTKEYACTIVE | SKF_CONFIRMHOTKEY);
        SystemParametersInfoW(aids[i].set, aids[i].size, now, 0);
    }
}

/** F1 to F12 are for the app, and the sound is that of the computer. */
static BOOL stays(BYTE vk) {
    return (vk >= VK_F1 && vk <= VK_F24) || (vk >= VK_VOLUME_MUTE && vk <= VK_MEDIA_PLAY_PAUSE);
}

static LRESULT CALLBACK onKey(int code, WPARAM message, LPARAM data) {
    if (code != HC_ACTION) return CallNextHookEx(NULL, code, message, data);
    const KBDLLHOOKSTRUCT *key = (const KBDLLHOOKSTRUCT *)data;
    BYTE vk = (BYTE)key->vkCode;
    BOOL up = (key->flags & LLKHF_UP) != 0, again = up || down[vk];
    // What Windows holds for pressed went down before we came: it has to see that key come up, or it stays down.
    // A window that hangs gets nothing, so that the player can leave it.
    BOOL take = !stays(vk) && GetAsyncKeyState(vk) >= 0 && GetForegroundWindow() == window && !IsHungAppWindow(window);
    // Programs that watch the keys go on doing so, such as a voice chat. What one of them keeps is not for the game.
    LRESULT kept = CallNextHookEx(NULL, code, message, data);
    down[vk] = take && !kept && !up;
    if (!take || kept) return kept;
    // The Windows key has no use in the game, and the Ctrl that comes with AltGr (0x21D) nobody pressed.
    if (vk == VK_LWIN || vk == VK_RWIN || key->scanCode == 0x21D) return 1;
    // As Windows writes it: one name for left and right, and a right Shift that is not marked as the second one.
    // Escape goes without its name: the browser gives the mouse back when it sees one, and the page goes by the place.
    WPARAM name = vk == VK_LSHIFT || vk == VK_RSHIFT ? VK_SHIFT : vk == VK_LCONTROL || vk == VK_RCONTROL ? VK_CONTROL
        : vk == VK_LMENU || vk == VK_RMENU ? VK_MENU : vk == VK_ESCAPE ? 0xFF : vk;
    BOOL second = (key->flags & LLKHF_EXTENDED) && vk != VK_RSHIFT;
    DWORD more = 1 | (key->scanCode & 0xFF) << 16 | (DWORD)second << 24 | (DWORD)again << 30 | (DWORD)up << 31;
    PostMessageW(window, up ? WM_KEYUP : WM_KEYDOWN, name, (LPARAM)more);
    return 1;
}

/** A thread of its own: while it waits every key of the computer waits, and the app can be busy. */
static DWORD WINAPI listen(void *ready) {
    MSG message;
    HHOOK hook = SetWindowsHookExW(WH_KEYBOARD_LL, onKey, GetModuleHandleW(NULL), 0);
    hooked = hook != NULL;
    PeekMessageW(&message, NULL, 0, 0, PM_NOREMOVE);      // from here on it can be told to end
    SetEvent(ready);
    while (hook && GetMessageW(&message, NULL, 0, 0) > 0) {}
    if (hook) UnhookWindowsHookEx(hook);
    return 0;
}

static void stop(void *unused) {
    if (!thread) return;
    if (hooked) setAids(FALSE);
    PostThreadMessageW(threadId, WM_QUIT, 0, 0);
    WaitForSingleObject(thread, INFINITE);
    CloseHandle(thread);
    thread = NULL;
    window = NULL;
    hooked = FALSE;
}

static void start(HWND next) {
    HANDLE ready = CreateEventW(NULL, TRUE, FALSE, NULL);
    if (!ready) return;
    memset(down, 0, sizeof down);
    window = next;
    thread = CreateThread(NULL, 0, listen, ready, 0, &threadId);
    if (thread) {
        SetThreadPriority(thread, THREAD_PRIORITY_HIGHEST);
        WaitForSingleObject(ready, INFINITE);
        if (hooked) setAids(TRUE);
    }
    CloseHandle(ready);
}

/** take(the handle of the window, or null to give the keys back): whether they are taken now. */
static napi_value take(napi_env env, napi_callback_info info) {
    size_t count = 1, size;
    napi_value arg, state;
    bool given = false;
    void *data;
    HWND next = NULL;
    napi_get_cb_info(env, info, &count, &arg, NULL, NULL);
    if (count) napi_is_buffer(env, arg, &given);
    if (given && napi_get_buffer_info(env, arg, &data, &size) == napi_ok && size == sizeof next) memcpy(&next, data, sizeof next);
    if (next != window || !hooked) {
        stop(NULL);
        if (next) start(next);
    }
    napi_get_boolean(env, hooked, &state);
    return state;
}

static napi_value init(napi_env env, napi_value exports) {
    napi_value fn;
    napi_add_env_cleanup_hook(env, stop, NULL);
    napi_create_function(env, "take", NAPI_AUTO_LENGTH, take, NULL, &fn);
    napi_set_named_property(env, exports, "take", fn);
    return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
