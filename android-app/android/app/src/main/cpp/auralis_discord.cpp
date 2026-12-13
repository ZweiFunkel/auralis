// Shows what Auralis plays as a Discord activity ("Listening to ...") straight from the phone, through the Discord app that is
// installed and signed in on it (Discord Social SDK, Rich Presence without account linking).
#include <jni.h>
#include <android/log.h>
#include <atomic>
#include <chrono>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#define DISCORDPP_IMPLEMENTATION
#include "discordpp.h"

static std::shared_ptr<discordpp::Client> g_client;
static std::atomic<bool> g_run{false};
static std::string g_status = ""; // "" = nothing sent yet, "ok", or the error text of the last update
static std::mutex g_mu;

static std::string str(JNIEnv* env, jstring s) {
  if (!s) return "";
  const char* c = env->GetStringUTFChars(s, nullptr);
  std::string r(c ? c : "");
  if (c) env->ReleaseStringUTFChars(s, c);
  return r;
}

extern "C" JNIEXPORT void JNICALL Java_de_novexlabs_auralis_DiscordPresence_nInit(JNIEnv*, jclass, jlong appId) {
  if (g_client) return;
  g_client = std::make_shared<discordpp::Client>();
  g_client->SetApplicationId(static_cast<uint64_t>(appId));
  g_run = true;
  std::thread([] {
    while (g_run) {
      discordpp::RunCallbacks();
      std::this_thread::sleep_for(std::chrono::milliseconds(100));
    }
  }).detach();
}

// startSec / endSec: unix seconds (0 = none); jamSize 0 = no jam
extern "C" JNIEXPORT void JNICALL Java_de_novexlabs_auralis_DiscordPresence_nSet(
    JNIEnv* env, jclass, jstring title, jstring artist, jstring album, jstring cover, jlong startSec, jlong endSec,
    jint display, jstring jamCode, jint jamSize) {
  if (!g_client) return;
  discordpp::Activity activity;
  activity.SetType(discordpp::ActivityTypes::Listening);
  activity.SetName("Auralis");
  activity.SetDetails(str(env, title));
  std::string a = str(env, artist), jam = str(env, jamCode);
  if (!jam.empty()) a = a.empty() ? "Jam" : a + " · Jam";
  if (!a.empty()) activity.SetState(a);
  activity.SetStatusDisplayType(display == 0 ? discordpp::StatusDisplayTypes::Name : display == 2 ? discordpp::StatusDisplayTypes::Details : discordpp::StatusDisplayTypes::State);
  discordpp::ActivityAssets assets;
  std::string c = str(env, cover), al = str(env, album);
  if (!c.empty()) assets.SetLargeImage(c);
  if (!al.empty()) assets.SetLargeText(al);
  activity.SetAssets(assets);
  if (startSec > 0) {
    discordpp::ActivityTimestamps ts;
    ts.SetStart(static_cast<uint64_t>(startSec));
    if (endSec > 0) ts.SetEnd(static_cast<uint64_t>(endSec));
    activity.SetTimestamps(ts);
  }
  if (!jam.empty()) {
    discordpp::ActivityParty party;
    party.SetId(jam);
    party.SetCurrentSize(jamSize > 0 ? jamSize : 1);
    party.SetMaxSize(jamSize > 1 ? jamSize : 2);
    activity.SetParty(party);
  }
  g_client->UpdateRichPresence(std::move(activity), [](discordpp::ClientResult r) {
    std::lock_guard<std::mutex> lk(g_mu);
    g_status = r.Successful() ? "ok" : r.Error();
    if (!r.Successful()) __android_log_print(ANDROID_LOG_WARN, "AuralisDiscord", "UpdateRichPresence: %s", r.Error().c_str());
  });
}

extern "C" JNIEXPORT void JNICALL Java_de_novexlabs_auralis_DiscordPresence_nClear(JNIEnv*, jclass) {
  if (!g_client) return;
  g_client->ClearRichPresence();
}

extern "C" JNIEXPORT jstring JNICALL Java_de_novexlabs_auralis_DiscordPresence_nStatus(JNIEnv* env, jclass) {
  std::lock_guard<std::mutex> lk(g_mu);
  return env->NewStringUTF(g_status.c_str());
}
