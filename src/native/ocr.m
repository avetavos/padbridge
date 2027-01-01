#import <Foundation/Foundation.h>
#import <Vision/Vision.h>
#include <node_api.h>

// The worker owns an immutable copy of just the HUD crop. Never keep a
// pointer into the caller's mutable (and potentially detachable) Buffer.
@interface PadBridgeOCRJob : NSObject {
@public
    napi_async_work work;
    napi_deferred deferred;
    size_t width, height;
    bool fast;
    NSData *pixels;
    NSArray<NSDictionary *> *lines;
}
@end
@implementation PadBridgeOCRJob
@end

static void scan(napi_env env, void *context) {
    @autoreleasepool {
        PadBridgeOCRJob *job = (__bridge PadBridgeOCRJob *)context;
        CGDataProviderRef data = CGDataProviderCreateWithCFData((__bridge CFDataRef)job->pixels);
        if (!data) return;
        CGColorSpaceRef rgb = CGColorSpaceCreateDeviceRGB();
        CGImageRef image = CGImageCreate(job->width, job->height, 8, 32, job->width * 4, rgb,
            kCGBitmapByteOrder32Big | kCGImageAlphaLast, data, NULL, false, kCGRenderingIntentDefault);
        CGColorSpaceRelease(rgb);
        CGDataProviderRelease(data);
        if (!image) return;
        @try {
            VNRecognizeTextRequest *request = [VNRecognizeTextRequest new];
            request.preferBackgroundProcessing = YES;  // Give stream rendering priority.
            // Subtitles are read many times a second: the fast reader has to do. The HUD is read now and then, with care.
            request.recognitionLevel = job->fast ? VNRequestTextRecognitionLevelFast : VNRequestTextRecognitionLevelAccurate;
            request.recognitionLanguages = @[@"en-US"];
            request.usesLanguageCorrection = NO;
            VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCGImage:image options:@{}];
            if (![handler performRequests:@[request] error:NULL]) return;
            NSMutableArray *lines = [NSMutableArray array];
            for (VNRecognizedTextObservation *observation in request.results) {
                VNRecognizedText *line = [observation topCandidates:1].firstObject;
                if (!line.string.length) continue;
                // Vision uses a bottom-left origin, canvas uses top-left.
                CGRect box = observation.boundingBox;
                [lines addObject:@{
                    @"text": line.string, @"confidence": @(line.confidence),
                    @"x": @(fmin(1, fmax(0, CGRectGetMidX(box)))),
                    @"y": @(fmin(1, fmax(0, 1 - CGRectGetMidY(box)))),
                    @"w": @(CGRectGetWidth(box)), @"h": @(CGRectGetHeight(box)),
                }];
            }
            job->lines = lines;
        } @catch (NSException *exception) {
            // Report a generic error without exposing any recognized text.
        } @finally {
            CGImageRelease(image);
        }
    }
}

static void complete(napi_env env, napi_status status, void *context) {
    @autoreleasepool {
        PadBridgeOCRJob *job = (__bridge_transfer PadBridgeOCRJob *)context;
        napi_delete_async_work(env, job->work);
        napi_value result;
        if (status != napi_ok || !job->lines) {
            napi_value message;
            napi_create_string_utf8(env, "Local OCR failed", NAPI_AUTO_LENGTH, &message);
            napi_create_error(env, NULL, message, &result);
            napi_reject_deferred(env, job->deferred, result);
            return;
        }
        napi_create_array_with_length(env, job->lines.count, &result);
        uint32_t index = 0;
        for (NSDictionary *line in job->lines) {
            napi_value item, text, value;
            napi_create_object(env, &item);
            napi_create_string_utf8(env, [line[@"text"] UTF8String], NAPI_AUTO_LENGTH, &text);
            napi_set_named_property(env, item, "text", text);
            for (NSString *key in @[@"confidence", @"x", @"y", @"w", @"h"]) {
                napi_create_double(env, [line[key] doubleValue], &value);
                napi_set_named_property(env, item, key.UTF8String, value);
            }
            napi_set_element(env, result, index++, item);
        }
        napi_resolve_deferred(env, job->deferred, result);
    }
}

static napi_value recognize(napi_env env, napi_callback_info info) {
    size_t count = 4, length;
    napi_value args[4], promise, name;
    bool fast = false;
    napi_typedarray_type type;
    double width, height;
    void *pixels;
    if (napi_get_cb_info(env, info, &count, args, NULL, NULL) != napi_ok || count < 3 ||
        napi_get_typedarray_info(env, args[0], &type, &length, &pixels, NULL, NULL) != napi_ok ||
        type != napi_uint8_array ||
        napi_get_value_double(env, args[1], &width) != napi_ok ||
        napi_get_value_double(env, args[2], &height) != napi_ok) {
        napi_throw_type_error(env, NULL, "Expected an RGBA Buffer, width and height");
        return NULL;
    }
    if (count > 3) napi_get_value_bool(env, args[3], &fast);      // anything but true or false leaves it at false
    if (!(width >= 1 && width <= 4096 && height >= 1 && height <= 4096) ||
        width != floor(width) || height != floor(height) || width * height > 1024 * 768 ||
        !pixels || length != width * height * 4) {
        napi_throw_range_error(env, NULL, "Invalid RGBA crop dimensions or length");
        return NULL;
    }

    PadBridgeOCRJob *job = [PadBridgeOCRJob new];
    job->width = (size_t)width;
    job->height = (size_t)height;
    job->fast = fast;
    job->pixels = [[NSData alloc] initWithBytes:pixels length:length];
    void *context = (__bridge_retained void *)job;
    if (napi_create_promise(env, &job->deferred, &promise) != napi_ok ||
        napi_create_string_utf8(env, "PadBridgeOCR", NAPI_AUTO_LENGTH, &name) != napi_ok ||
        napi_create_async_work(env, NULL, name, scan, complete, context, &job->work) != napi_ok ||
        napi_queue_async_work(env, job->work) != napi_ok) {
        if (job->work) napi_delete_async_work(env, job->work);
        (void)CFBridgingRelease(context);
        napi_throw_error(env, NULL, "Could not schedule local OCR");
        return NULL;
    }
    return promise;
}

static napi_value init(napi_env env, napi_value exports) {
    napi_value fn;
    napi_create_function(env, "recognize", NAPI_AUTO_LENGTH, recognize, NULL, &fn);
    napi_set_named_property(env, exports, "recognize", fn);
    return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
