package com.workbuddy.bridge

/** JNI bridge into libnative-lib.so / libnode.so. */
object NodeBridge {
    init {
        System.loadLibrary("node")
        System.loadLibrary("native-lib")
    }

    /** Blocks the calling thread until the Node event loop exits; returns the exit code. */
    external fun startNode(args: Array<String>): Int
}
