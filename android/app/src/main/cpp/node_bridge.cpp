// JNI entry point that boots the embedded Node.js runtime (nodejs-mobile 18.20.4)
// inside the :node process and redirects its stdout/stderr to logcat.
#include <jni.h>
#include <android/log.h>
#include <pthread.h>
#include <unistd.h>
#include <cstdlib>
#include <cstring>
#include <cstdio>

#include "node.h"

#define LOG_TAG "WBBridge"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, LOG_TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)

static int g_stdout_pipe[2];
static int g_stderr_pipe[2];

static void* pump_fd(void* arg) {
    int fd = static_cast<int>(reinterpret_cast<intptr_t>(arg));
    char buf[2048];
    ssize_t n;
    while ((n = read(fd, buf, sizeof(buf) - 1)) > 0) {
        buf[n] = '\0';
        // Strip a single trailing newline; logcat adds its own.
        if (n > 0 && buf[n - 1] == '\n') buf[n - 1] = '\0';
        __android_log_write(ANDROID_LOG_INFO, LOG_TAG, buf);
    }
    return nullptr;
}

static void start_std_redirect() {
    setvbuf(stdout, nullptr, _IONBF, 0);
    if (pipe(g_stdout_pipe) == 0) {
        dup2(g_stdout_pipe[1], STDOUT_FILENO);
        pthread_t t;
        if (pthread_create(&t, nullptr, pump_fd,
                           reinterpret_cast<void*>(static_cast<intptr_t>(g_stdout_pipe[0]))) == 0) {
            pthread_detach(t);
        }
    }
    setvbuf(stderr, nullptr, _IONBF, 0);
    if (pipe(g_stderr_pipe) == 0) {
        dup2(g_stderr_pipe[1], STDERR_FILENO);
        pthread_t t;
        if (pthread_create(&t, nullptr, pump_fd,
                           reinterpret_cast<void*>(static_cast<intptr_t>(g_stderr_pipe[0]))) == 0) {
            pthread_detach(t);
        }
    }
}

// Calls node::Start(argc, argv) and blocks until the Node event loop exits.
// Must be invoked on a thread with a large stack (the service uses 16 MB).
extern "C" JNIEXPORT jint JNICALL
Java_com_workbuddy_bridge_NodeBridge_startNode(JNIEnv* env, jclass, jobjectArray arguments) {
    jsize count = env->GetArrayLength(arguments);
    if (count <= 0) return -2;

    // libuv requires argv strings to live in one contiguous block.
    size_t total = 0;
    for (jsize i = 0; i < count; i++) {
        jstring s = static_cast<jstring>(env->GetObjectArrayElement(arguments, i));
        const char* c = env->GetStringUTFChars(s, nullptr);
        total += strlen(c) + 1;
        env->ReleaseStringUTFChars(s, c);
        env->DeleteLocalRef(s);
    }

    char* buffer = static_cast<char*>(calloc(total + 1, 1));
    char** argv = static_cast<char**>(calloc(static_cast<size_t>(count), sizeof(char*)));
    if (buffer == nullptr || argv == nullptr) {
        free(buffer);
        free(argv);
        return -3;
    }

    char* cursor = buffer;
    for (jsize i = 0; i < count; i++) {
        jstring s = static_cast<jstring>(env->GetObjectArrayElement(arguments, i));
        const char* c = env->GetStringUTFChars(s, nullptr);
        size_t len = strlen(c);
        memcpy(cursor, c, len);
        argv[i] = cursor;
        cursor += len + 1;
        env->ReleaseStringUTFChars(s, c);
        env->DeleteLocalRef(s);
    }

    start_std_redirect();
    LOGI("node::Start argc=%d argv[1]=%s", static_cast<int>(count), argv[1]);

    int code = node::Start(static_cast<int>(count), argv);

    LOGE("node::Start returned %d", code);
    free(argv);
    free(buffer);
    return static_cast<jint>(code);
}
