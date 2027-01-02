// SPDX-License-Identifier: LicenseRef-AGPL-3.0-only-OpenSSL
//
// Commands of PadBridge for chiaki-ng, see NOTICE beside this file. scripts/ps-bridge.sh builds this
// file into chiaki-ng. With these, PadBridge signs the player in to PSN, lists the consoles of the
// account, registers one and plays on one that is not on this network, without the window of chiaki-ng:
//
//   chiaki padbridge consoles          the PS5 consoles of the account, who is signed in, and where to sign in
//   chiaki padbridge signin            takes the address Sony sent the browser back to, on stdin
//   chiaki padbridge signout           forgets who is signed in on this computer
//   chiaki padbridge register <duid>   registers that console with this computer, through PSN
//   chiaki padbridge wake <name> <address>   tells that console of this network, registered and in rest mode, to wake up
//   chiaki padbridge stream <duid>     plays on that console through PSN, wherever it is, until the stream ends
//
// The answer is one line on stdout: PADBRIDGE and JSON. No answer carries a token or a key.
// stream answers only when it cannot play, or when the console wants the login passcode of its user first.
// A stream, this one and chiaki-ng's own for a console at home, is spoken to by stdin: see PadBridgeWatch().

#include "discoverymanager.h"
#include "jsonrequester.h"
#include "psnaccountid.h"
#include "psntoken.h"
#include "qmlbackend.h"
#include "qmlmainwindow.h"
#include "settings.h"
#include "streamsession.h"

#include <chiaki/remote/holepunch.h>

#include <QCoreApplication>
#include <QDateTime>
#include <QEventLoop>
#include <QFutureWatcher>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QSettings>
#include <QTimer>
#include <QUrl>
#include <QUrlQuery>
#include <QtConcurrent>

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <string>
#include <thread>

void PadBridgeWatch(QCoreApplication &app, QmlMainWindow &window);

namespace {

// Who is signed in: the name PSN knows the account by, and its pictures. The name of the person is not asked for.
// Of Sony's addresses for a profile, this old one is the one that takes the token of Remote Play.
const char *PROFILE = "https://us-prof.np.community.playstation.net/userProfile/v1/users/me/profile2?fields=onlineId,avatarUrls,personalDetail(profilePictureUrls)&avatarSizes=xl&profilePictureSizes=xl";

int answer(const QJsonObject &object)
{
	printf("PADBRIDGE %s\n", QJsonDocument(object).toJson(QJsonDocument::Compact).constData());
	fflush(stdout);
	return 0;
}

// Where the player signs in, and the address Sony sends the browser to afterwards.
QJsonObject signIn()
{
	char duid[CHIAKI_DUID_STR_SIZE];
	size_t size = sizeof(duid);
	chiaki_holepunch_generate_client_device_uid(duid, &size);
	return {{"signin", PSNAuth::LOGIN_URL + "duid=" + QString(duid) + "&"}, {"back", QString::fromStdString(PSNAuth::REDIRECT_PAGE)}};
}

// The answer when PSN cannot be used as it is: the player can always sign in again.
QJsonObject failed(const char *error)
{
	QJsonObject object = signIn();
	object["error"] = error;
	return object;
}

// A token that is good for another minute; Sony is asked for a new one when the old one has run out.
// Empty when there is none: signedOut says whether the player has to sign in, or Sony did not answer.
QString token(Settings *settings, bool &signedOut)
{
	signedOut = settings->GetPsnRefreshToken().isEmpty() || settings->GetPsnAuthToken().isEmpty();
	if(signedOut)
		return {};
	QDateTime expiry = QDateTime::fromString(settings->GetPsnAuthTokenExpiry(), settings->GetTimeFormat());
	if(expiry.isValid() && QDateTime::currentDateTime().addSecs(60) < expiry)
		return settings->GetPsnAuthToken();
	bool ok = false;
	QEventLoop loop;
	PSNToken refresh(settings);
	QObject::connect(&refresh, &PSNToken::PSNTokenSuccess, &loop, [&ok] { ok = true; });
	QObject::connect(&refresh, &PSNToken::UnauthorizedError, &loop, [&signedOut] { signedOut = true; });
	QObject::connect(&refresh, &PSNToken::Finished, &loop, &QEventLoop::quit);
	refresh.RefreshPsnToken(settings->GetPsnRefreshToken());
	loop.exec();
	settings->Sync();
	return ok ? settings->GetPsnAuthToken() : QString();
}

int consoles(Settings *settings)
{
	bool signedOut = false;
	QString psn = token(settings, signedOut);
	if(psn.isEmpty())
		return answer(signedOut ? signIn() : failed("psn"));
	// Who is signed in is asked while the list is: the request leaves now, and its answer is taken after the list.
	QJsonObject me;
	bool answered = false;
	QEventLoop asked;
	JsonRequester profile;
	QObject::connect(&profile, &JsonRequester::requestFinished, &asked, [&](const QString &, const QJsonDocument &document) {
		me = document.object()["profile"].toObject();
		answered = true;
		asked.quit();
	});
	QObject::connect(&profile, &JsonRequester::requestError, &asked, [&] { answered = true; asked.quit(); });
	profile.makeGetRequest(PROFILE, JsonRequester::generateBearerAuthHeader(psn));
	QCoreApplication::processEvents();
	ChiakiLog log;
	chiaki_log_init(&log, CHIAKI_LOG_ERROR, chiaki_log_cb_print, nullptr);
	ChiakiHolepunchDeviceInfo *devices = nullptr;
	size_t count = 0;
	ChiakiErrorCode err = CHIAKI_ERR_UNKNOWN;
	for(int tries = 0; tries < 3 && err != CHIAKI_ERR_SUCCESS; tries++)
		err = chiaki_holepunch_list_devices(psn.toUtf8().constData(), CHIAKI_HOLEPUNCH_CONSOLE_TYPE_PS5, &devices, &count, &log);
	if(err != CHIAKI_ERR_SUCCESS)
		return answer(failed("list"));
	QJsonArray list;
	for(size_t i = 0; i < count; i++)
	{
		QString name = QString::fromUtf8(devices[i].device_name);
		QByteArray duid(reinterpret_cast<const char *>(devices[i].device_uid), sizeof(devices[i].device_uid));
		list.append(QJsonObject{
			{"name", name},
			{"duid", QString(duid.toHex())},
			{"remote", devices[i].remoteplay_enabled},
			{"registered", settings->GetNicknameRegisteredHostRegistered(name)}});
	}
	chiaki_holepunch_free_device_list(&devices);
	QJsonObject object = signIn();   // also with the list: the player may want to sign in as somebody else
	object["consoles"] = list;
	// The list is good without the profile, so that one is not waited for long.
	if(!answered)
	{
		QTimer::singleShot(3000, &asked, &QEventLoop::quit);
		asked.exec();
	}
	// The player's own picture before the avatar, as the PS App chooses.
	QString name = me["onlineId"].toString();
	QString picture = me["personalDetail"].toObject()["profilePictureUrls"].toArray().at(0).toObject()["profilePictureUrl"].toString();
	if(picture.isEmpty())
		picture = me["avatarUrls"].toArray().at(0).toObject()["avatarUrl"].toString();
	object["me"] = QJsonObject{{"name", name}, {"picture", picture}};
	return answer(object);
}

int signin(Settings *settings)
{
	std::string line;
	std::getline(std::cin, line);
	QString code = QUrlQuery(QUrl(QString::fromStdString(line).trimmed())).queryItemValue("code");
	if(code.isEmpty())
		return answer(failed("code"));
	bool ok = false;
	QEventLoop loop;
	PSNAccountID account(settings);
	QObject::connect(&account, &PSNAccountID::AccountIDResponse, &loop, [&ok] { ok = true; });
	QObject::connect(&account, &PSNAccountID::Finished, &loop, &QEventLoop::quit);
	account.GetPsnAccountId(code);
	loop.exec();
	settings->Sync();
	// What went wrong is not passed on: the text of an error of the network carries the address asked, and that one has the token in it.
	return answer(ok ? QJsonObject{{"ok", true}} : failed("psn"));
}

// As the window of chiaki-ng signs out: the tokens go, and the consoles stay registered.
int signout(Settings *settings)
{
	settings->SetPsnAuthToken("");
	settings->SetPsnRefreshToken("");
	settings->SetPsnAuthTokenExpiry("");
	settings->SetPsnAccountId("");
	settings->Sync();
	return answer({{"ok", true}});
}

int enroll(QCoreApplication &app, Settings *settings, const QString &duid)
{
	bool signedOut = false;
	if(token(settings, signedOut).isEmpty())
		return answer(signedOut ? signIn() : failed("psn"));
	StreamSessionConnectInfo info(settings, CHIAKI_TARGET_PS5_1, QString(), QString(), QByteArray(), QByteArray(), QString(), duid, true, false, false, false);
	info.hw_decoder.clear();   // No picture comes while registering, and "auto" is a choice the window of chiaki-ng makes.
	StreamSession session(info);
	QString name;
	QObject::connect(&session, &StreamSession::AutoRegistSucceeded, &app, [&](const ChiakiRegisteredHost &host) {
		settings->AddRegisteredHost(host);
		settings->Sync();
		name = QString::fromUtf8(host.server_nickname);
	});
	QObject::connect(&session, &StreamSession::SessionQuit, &app, &QCoreApplication::quit, Qt::QueuedConnection);
	// Through the servers of PSN to the console, as chiaki-ng does for its own automatic registration.
	QFutureWatcher<ChiakiErrorCode> reached;
	QObject::connect(&reached, &QFutureWatcher<ChiakiErrorCode>::finished, &app, [&] {
		try
		{
			if(reached.result() != CHIAKI_ERR_SUCCESS)
				throw reached.result();
			session.Start();
		}
		catch(...)
		{
			app.quit();
		}
	});
	reached.setFuture(QtConcurrent::run([&session, duid] { return session.ConnectPsnConnection(duid, true); }));
	QTimer::singleShot(90000, &app, &QCoreApplication::quit);
	app.exec();
	if(name.isEmpty())
	{
		answer(failed("register"));
		std::_Exit(1);   // The way to the console may still be sought: there is nothing to tidy up that is worth waiting for.
	}
	return answer({{"name", name}});
}

// The key that wakes a console is in the settings of chiaki-ng since it was registered, and stays there.
int wake(Settings *settings, const QString &name, const QString &address)
{
	const RegisteredHost console = settings->GetNicknameRegisteredHost(name);
	try
	{
		DiscoveryManager().SendWakeup(address, console.GetRPRegistKey(), chiaki_target_is_ps5(console.GetTarget()));
	}
	catch(const std::exception &)   // not registered here, or no network
	{
		return answer({{"error", "wake"}});
	}
	return answer({{"ok", true}});
}

// The last thing a stream does. chiaki-ng marks a start of Vulkan until its window has shown a frame, and takes a mark
// that it finds for a crash: from then on it draws with OpenGL. Here no window shows any, so the mark is taken away.
[[noreturn]] void end(int code)
{
	QSettings settings;
	settings.setValue("settings/vulkan_startup_pending", false);
	settings.sync();
	std::_Exit(code);
}

// The end of a stream, once chiaki-ng has let its session go. Deleting that comes first: it tells the console, and takes
// the session on PSN away, and while that one is there PSN makes no new one: the same console again fails at once.
// Then out, and not by the end of main(): taking the window apart crashes now and then, in a thread of chiaki-ng
// that is still asking PSN for consoles.
[[noreturn]] void leave(int code)
{
	QCoreApplication::sendPostedEvents(nullptr, QEvent::DeferredDelete);
	end(code);
}

// A console that is not on this network. chiaki-ng finds the way to it through PSN, wakes it and
// registers for this one session. The picture goes where CHIAKI_STREAM_OUT_URL says, as for a console at home.
int play(QCoreApplication &app, Settings *settings, const QString &duid)
{
	bool signedOut = false;
	if(token(settings, signedOut).isEmpty())
		return answer(failed("psn"));
	StreamSessionConnectInfo info(settings, CHIAKI_TARGET_PS5_1, QString(), QString(), QByteArray(), QByteArray(), QString(), duid, false, false, false, false);
	QmlMainWindow window(info);   // chiaki-ng streams in its window, and this one is never shown
	PadBridgeWatch(app, window);
	QmlBackend *backend = window.getBackend();
	// chiaki-ng tells a failure in that window, where nobody is looking, and waits there.
	QObject::connect(backend, &QmlBackend::connectStateChanged, &app, [backend] {
		const char *error = nullptr;
		switch(backend->connectState())
		{
			case QmlBackend::PsnConnectState::ConnectFailedStart: error = "start"; break;
			case QmlBackend::PsnConnectState::ConnectFailedConsoleUnreachable: error = "unreachable"; break;
			case QmlBackend::PsnConnectState::ConnectFailed: error = "connect"; break;
			default: return;
		}
		answer({{"error", error}});
		// Right after this chiaki-ng lets its session go.
		QMetaObject::invokeMethod(QCoreApplication::instance(), [] { leave(1); }, Qt::QueuedConnection);
	});
	return app.exec();   // until PadBridgeWatch() sees the stream end
}

} // namespace

// A stream has no window to ask or to be closed in, so the app speaks to it by stdin: a line is the login
// passcode of the console's user, which chiaki-ng would ask for in a dialog, and the end of stdin is the word to stop.
void PadBridgeWatch(QCoreApplication &app, QmlMainWindow &window)
{
	QmlBackend *backend = window.getBackend();
	// A computer that cannot decode the picture. chiaki-ng told so in its window while that was being made, and waits there.
	if(!backend->qmlSession())
	{
		answer({{"error", "session"}});
		leave(1);
	}
	static bool given = false;   // asked again after a passcode: that one was wrong
	QObject::connect(backend, &QmlBackend::sessionPinDialogRequested, &app, [] { answer({{"pin", given ? "wrong" : "wanted"}}); });
	// No session any more: the stream is over, or could not start, which chiaki-ng would tell in its window and stay.
	QObject::connect(backend, &QmlBackend::sessionChanged, &app, [](StreamSession *session) { if(!session) leave(0); });
	// On a thread of its own: Windows has no other way to wait for a pipe.
	std::thread([&app, backend] {
		for(std::string line; std::getline(std::cin, line);)
			QMetaObject::invokeMethod(&app, [backend, line] {
				given = true;
				backend->enterPin(QString::fromStdString(line).trimmed());
			});
		// chiaki-ng takes no SIGTERM once SDL is up. While the way through PSN is still being made there is no stream
		// to stop: the try is called off as the button of its window does, and ends as one that failed.
		QMetaObject::invokeMethod(&app, [backend] {
			QmlBackend::PsnConnectState state = backend->connectState();
			if(state == QmlBackend::PsnConnectState::InitiatingConnection || state == QmlBackend::PsnConnectState::RegisteringConsole)
				backend->psnCancel(false);
			else
				backend->stopSession(false);
		});
		// Whatever comes of that: letting the session go has once held the other thread for 20 s.
		std::this_thread::sleep_for(std::chrono::seconds(5));
		end(0);
	}).detach();
}

// Before every stream, at home or through PSN. The play window shows H.264 only, and chiaki-ng asks a PS5 for HEVC until
// its settings say otherwise. The size is the player's choice in PadBridge, lines and kbit/s: "1080 15000".
void PadBridgePicture(Settings *settings)
{
	settings->SetCodecLocalPS5(CHIAKI_CODEC_H264);
	settings->SetCodecRemotePS5(CHIAKI_CODEC_H264);
	const QStringList choice = qEnvironmentVariable("PADBRIDGE_PICTURE").split(' ');
	if(choice.size() == 2)
	{
		ChiakiVideoResolutionPreset size = choice[0] == "720" ? CHIAKI_VIDEO_RESOLUTION_PRESET_720p : CHIAKI_VIDEO_RESOLUTION_PRESET_1080p;
		settings->SetResolutionLocalPS5(size);
		settings->SetResolutionRemotePS5(size);
		settings->SetBitrateLocalPS5(choice[1].toUInt());
		settings->SetBitrateRemotePS5(choice[1].toUInt());
	}
	settings->Sync();
}

int PadBridgeCommand(QCoreApplication &app, const QStringList &args, Settings *settings)
{
	QString command = args.value(1);
	if(command == "consoles")
		return consoles(settings);
	if(command == "signout")
		return signout(settings);
	if(command == "signin")
		return signin(settings);
	if(command == "register" && args.size() == 3)
		return enroll(app, settings, args[2]);
	if(command == "wake" && args.size() == 4)
		return wake(settings, args[2], args[3]);
	if(command == "stream" && args.size() == 3)
		return play(app, settings, args[2]);
	return answer({{"error", "command"}});
}
