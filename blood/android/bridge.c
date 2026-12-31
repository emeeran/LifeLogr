// Asks MainActivity for the things only Java can do: pick a file, open one, read a thumbnail.
// The answer comes back later as an event with the same tag.
#include <jni.h>
#include <stddef.h>
#include <stdint.h>

static JavaVM *vm;
static jclass activity;
static jmethodID ask, night;

int lifelogr_bridge_load(uint64_t raw) {
    vm = (JavaVM *)(uintptr_t)raw;
    JNIEnv *env;
    if ((*vm)->GetEnv(vm, (void **)&env, JNI_VERSION_1_6) != JNI_OK) return 0;
    jclass found = (*env)->FindClass(env, "com/lifelogr/blood/MainActivity");
    if (!found) return 0;
    activity = (*env)->NewGlobalRef(env, found);
    ask = (*env)->GetStaticMethodID(env, found, "ask", "(IJ[B)V");
    night = (*env)->GetStaticMethodID(env, found, "night", "()Z");
    return activity && ask && night;
}

void lifelogr_bridge_ask(int32_t what, uint64_t tag, const uint8_t *text, uint64_t len) {
    JNIEnv *env;
    int attached = 0;
    if (!ask) return;
    if ((*vm)->GetEnv(vm, (void **)&env, JNI_VERSION_1_6) != JNI_OK) {
        if ((*vm)->AttachCurrentThread(vm, &env, NULL) != JNI_OK) return;
        attached = 1;
    }
    jbyteArray bytes = (*env)->NewByteArray(env, (jsize)len);
    if (bytes) {
        (*env)->SetByteArrayRegion(env, bytes, 0, (jsize)len, (const jbyte *)text);
        (*env)->CallStaticVoidMethod(env, activity, ask, (jint)what, (jlong)tag, bytes);
        (*env)->DeleteLocalRef(env, bytes);
    }
    if ((*env)->ExceptionCheck(env)) (*env)->ExceptionClear(env);
    if (attached) (*vm)->DetachCurrentThread(vm);
}

// Asked once, as the view opens, so that the first frame already has the right colours.
int32_t lifelogr_bridge_dark(void) {
    JNIEnv *env;
    if (!night || (*vm)->GetEnv(vm, (void **)&env, JNI_VERSION_1_6) != JNI_OK) return 0;
    jboolean dark = (*env)->CallStaticBooleanMethod(env, activity, night);
    if ((*env)->ExceptionCheck(env)) { (*env)->ExceptionClear(env); return 0; }
    return dark ? 1 : 0;
}
