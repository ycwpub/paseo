#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>

@interface PaseoIslandPanel : NSPanel
@end

@implementation PaseoIslandPanel
- (BOOL)canBecomeKeyWindow {
  return NO;
}
- (BOOL)canBecomeMainWindow {
  return NO;
}
@end

@interface PaseoIslandHost : NSObject <WKScriptMessageHandler, WKNavigationDelegate>
@property(nonatomic, strong) PaseoIslandPanel *panel;
@property(nonatomic, strong) WKWebView *webView;
@property(nonatomic, strong) id pendingState;
@property(nonatomic, strong) id outsideClickMonitor;
@property(nonatomic, strong) NSTrackingArea *hoverTrackingArea;
@property(nonatomic, assign) NSUInteger hoverGeneration;
@property(nonatomic, assign) BOOL webReady;
@property(nonatomic, assign) BOOL readyEmitted;
@property(nonatomic, assign) BOOL expanded;
@end

@implementation PaseoIslandHost

- (void)handleMessage:(NSDictionary *)message {
  NSString *type = message[@"type"];
  if (![type isKindOfClass:[NSString class]]) return;

  if ([type isEqualToString:@"init"]) {
    NSString *html = message[@"html"];
    if ([html isKindOfClass:[NSString class]]) {
      [self createPanelIfNeededWithHTML:html];
    }
    return;
  }
  if ([type isEqualToString:@"state"]) {
    NSNumber *width = message[@"width"];
    NSNumber *height = message[@"height"];
    id state = message[@"state"];
    if (![width isKindOfClass:[NSNumber class]] || ![height isKindOfClass:[NSNumber class]] ||
        state == nil) {
      return;
    }
    self.pendingState = state;
    NSNumber *displayId = [message[@"displayId"] isKindOfClass:[NSNumber class]]
                              ? message[@"displayId"]
                              : nil;
    BOOL expanded =
        [state isKindOfClass:[NSDictionary class]] && [state[@"expanded"] boolValue];
    self.expanded = expanded;
    [self positionOnDisplay:displayId
                      width:(CGFloat)width.doubleValue
                     height:(CGFloat)height.doubleValue
                   expanded:expanded];
    [self sendPendingState];
    [self.panel orderFrontRegardless];
    return;
  }
  if ([type isEqualToString:@"hide"]) {
    self.hoverGeneration += 1;
    self.expanded = NO;
    [self.panel orderOut:nil];
    return;
  }
  if ([type isEqualToString:@"shutdown"]) {
    [NSApp terminate:nil];
  }
}

- (void)createPanelIfNeededWithHTML:(NSString *)html {
  if (self.panel != nil) return;

  WKWebViewConfiguration *configuration = [[WKWebViewConfiguration alloc] init];
  [configuration.userContentController addScriptMessageHandler:self name:@"paseoIsland"];
  WKWebView *webView = [[WKWebView alloc] initWithFrame:NSZeroRect configuration:configuration];
  webView.navigationDelegate = self;
  if (@available(macOS 12.0, *)) {
    webView.underPageBackgroundColor = NSColor.clearColor;
  }

  PaseoIslandPanel *panel =
      [[PaseoIslandPanel alloc] initWithContentRect:NSZeroRect
                                          styleMask:(NSWindowStyleMaskBorderless |
                                                     NSWindowStyleMaskNonactivatingPanel)
                                            backing:NSBackingStoreBuffered
                                              defer:NO];
  panel.backgroundColor = NSColor.clearColor;
  panel.opaque = NO;
  panel.hasShadow = NO;
  panel.hidesOnDeactivate = NO;
  panel.movable = NO;
  panel.releasedWhenClosed = NO;
  panel.ignoresMouseEvents = NO;
  panel.acceptsMouseMovedEvents = YES;
  panel.animationBehavior = NSWindowAnimationBehaviorNone;
  panel.sharingType = NSWindowSharingReadOnly;
  panel.level = NSScreenSaverWindowLevel;
  panel.collectionBehavior =
      NSWindowCollectionBehaviorCanJoinAllSpaces |
      NSWindowCollectionBehaviorFullScreenAuxiliary |
      NSWindowCollectionBehaviorStationary |
      NSWindowCollectionBehaviorIgnoresCycle;
  panel.contentView = webView;

  self.panel = panel;
  self.webView = webView;
  // WebKit's hover tracking is inactive while this nonactivating panel is not key.
  // Track entry independently so revealing unread details never steals focus.
  self.hoverTrackingArea = [[NSTrackingArea alloc]
      initWithRect:NSZeroRect
           options:(NSTrackingMouseEnteredAndExited | NSTrackingActiveAlways |
                    NSTrackingInVisibleRect)
             owner:self
          userInfo:nil];
  [webView addTrackingArea:self.hoverTrackingArea];
  [self installOutsideClickMonitor];
  [webView loadHTMLString:html baseURL:nil];
}

- (void)mouseEntered:(NSEvent *)event {
  NSUInteger generation = ++self.hoverGeneration;
  __weak PaseoIslandHost *weakSelf = self;
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 80 * NSEC_PER_MSEC),
                 dispatch_get_main_queue(), ^{
                   PaseoIslandHost *strongSelf = weakSelf;
                   if (strongSelf == nil || strongSelf.hoverGeneration != generation ||
                       strongSelf.expanded || !strongSelf.panel.isVisible ||
                       !NSPointInRect(NSEvent.mouseLocation, strongSelf.panel.frame)) {
                     return;
                   }
                   id state = strongSelf.pendingState;
                   id items = [state isKindOfClass:[NSDictionary class]] ? state[@"items"] : nil;
                   if (![items isKindOfClass:[NSArray class]] || [items count] == 0) return;
                   [strongSelf emit:@{@"type" : @"setExpanded", @"expanded" : @YES}];
                 });
}

- (void)mouseExited:(NSEvent *)event {
  self.hoverGeneration += 1;
}

- (void)installOutsideClickMonitor {
  if (self.outsideClickMonitor != nil) return;
  __weak PaseoIslandHost *weakSelf = self;
  self.outsideClickMonitor =
      [NSEvent addGlobalMonitorForEventsMatchingMask:(NSEventMaskLeftMouseUp |
                                                       NSEventMaskRightMouseUp |
                                                       NSEventMaskOtherMouseUp)
                                             handler:^(NSEvent *event) {
                                               PaseoIslandHost *strongSelf = weakSelf;
                                               if (strongSelf == nil || !strongSelf.expanded ||
                                                   !strongSelf.panel.isVisible) {
                                                 return;
                                               }
                                               NSPoint location = NSEvent.mouseLocation;
                                               if (NSPointInRect(location, strongSelf.panel.frame)) {
                                                 return;
                                               }
                                               strongSelf.expanded = NO;
                                               [strongSelf emit:@{
                                                 @"type" : @"setExpanded",
                                                 @"expanded" : @NO,
                                               }];
                                             }];
}

- (CGFloat)menuBarDepthForScreen:(NSScreen *)screen {
  NSRect screenFrame = screen.frame;
  NSRect visibleFrame = screen.visibleFrame;
  CGFloat depth = MAX(0, NSMaxY(screenFrame) - NSMaxY(visibleFrame));
  if (@available(macOS 12.0, *)) {
    depth = MAX(depth, screen.safeAreaInsets.top);
  }
  return depth > 0 ? depth : 38;
}

- (CGFloat)notchWidthForScreen:(NSScreen *)screen {
  if (@available(macOS 12.0, *)) {
    NSRect leftArea = screen.auxiliaryTopLeftArea;
    NSRect rightArea = screen.auxiliaryTopRightArea;
    if (!NSIsEmptyRect(leftArea) && !NSIsEmptyRect(rightArea)) {
      CGFloat width = NSMinX(rightArea) - NSMaxX(leftArea);
      if (width >= 80 && width <= 420) return width;
    }
  }
  return 0;
}

- (NSSize)resolvedSizeForScreen:(NSScreen *)screen
                 requestedWidth:(CGFloat)requestedWidth
                requestedHeight:(CGFloat)requestedHeight
                       expanded:(BOOL)expanded {
  NSRect screenFrame = screen.frame;
  if (expanded) {
    return NSMakeSize(
        MIN(MAX(304, requestedWidth), MAX(304, NSWidth(screenFrame) - 24)),
        MIN(MAX(180, requestedHeight), MAX(180, NSHeight(screenFrame) - 24)));
  }

  CGFloat notchWidth = [self notchWidthForScreen:screen];
  CGFloat compactWidth = notchWidth > 0 ? notchWidth + 108 : requestedWidth;
  CGFloat menuBarHeight = [self menuBarDepthForScreen:screen];
  CGFloat compactHeight = menuBarHeight > 0 ? menuBarHeight : requestedHeight;
  return NSMakeSize(
      MIN(MAX(280, compactWidth), MAX(280, NSWidth(screenFrame) - 24)),
      MIN(MAX(32, compactHeight), 42));
}

- (void)positionOnDisplay:(NSNumber *)displayId
                    width:(CGFloat)requestedWidth
                   height:(CGFloat)requestedHeight
                 expanded:(BOOL)expanded {
  NSScreen *target = nil;
  for (NSScreen *screen in NSScreen.screens) {
    NSNumber *number = screen.deviceDescription[@"NSScreenNumber"];
    if (displayId == nil || number.unsignedIntValue == displayId.unsignedIntValue) {
      target = screen;
      break;
    }
  }
  if (target == nil) target = NSScreen.mainScreen ?: NSScreen.screens.firstObject;
  if (target == nil || self.panel == nil) return;

  NSRect screenFrame = target.frame;
  NSSize size = [self resolvedSizeForScreen:target
                             requestedWidth:requestedWidth
                            requestedHeight:requestedHeight
                                   expanded:expanded];
  NSRect frame = NSMakeRect(
      NSMidX(screenFrame) - size.width / 2,
      NSMaxY(screenFrame) - size.height,
      size.width,
      size.height);
  BOOL shouldAnimate = self.panel.isVisible && !NSEqualRects(self.panel.frame, frame);
  [self.panel setFrame:frame display:YES animate:shouldAnimate];
  [self emit:@{
    @"type" : @"positioned",
    @"displayId" : displayId ?: @0,
    @"x" : @(frame.origin.x),
    @"top" : @(NSMaxY(screenFrame) - NSMaxY(frame)),
    @"width" : @(frame.size.width),
    @"height" : @(frame.size.height),
    @"expanded" : @(expanded),
  }];
}

- (void)sendPendingState {
  if (!self.webReady || self.webView == nil || self.pendingState == nil) return;
  if (![NSJSONSerialization isValidJSONObject:self.pendingState]) return;
  NSData *data = [NSJSONSerialization dataWithJSONObject:self.pendingState options:0 error:nil];
  NSString *json = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
  if (json == nil) return;
  NSString *script = [NSString stringWithFormat:@"window.__PASEO_ISLAND_RECEIVE__(%@);", json];
  [self.webView evaluateJavaScript:script completionHandler:nil];
}

- (void)markWebReady {
  self.webReady = YES;
  if (!self.readyEmitted) {
    self.readyEmitted = YES;
    [self emit:@{@"type" : @"ready"}];
  }
  [self sendPendingState];
}

- (void)emit:(NSDictionary *)message {
  if (![NSJSONSerialization isValidJSONObject:message]) return;
  NSData *data = [NSJSONSerialization dataWithJSONObject:message options:0 error:nil];
  if (data == nil) return;
  [[NSFileHandle fileHandleWithStandardOutput] writeData:data];
  [[NSFileHandle fileHandleWithStandardOutput] writeData:[NSData dataWithBytes:"\n" length:1]];
}

- (void)userContentController:(WKUserContentController *)userContentController
      didReceiveScriptMessage:(WKScriptMessage *)message {
  if (![message.body isKindOfClass:[NSDictionary class]]) return;
  NSDictionary *body = message.body;
  if ([body[@"type"] isEqualToString:@"ready"]) {
    [self markWebReady];
    return;
  }
  [self emit:body];
}

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
  [self markWebReady];
}

- (void)dealloc {
  if (self.outsideClickMonitor != nil) {
    [NSEvent removeMonitor:self.outsideClickMonitor];
  }
}

@end

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    NSApplication *application = NSApplication.sharedApplication;
    [application setActivationPolicy:NSApplicationActivationPolicyAccessory];
    PaseoIslandHost *host = [[PaseoIslandHost alloc] init];

    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
      char *line = NULL;
      size_t capacity = 0;
      while (getline(&line, &capacity, stdin) != -1) {
        @autoreleasepool {
          NSString *text = [NSString stringWithUTF8String:line];
          NSData *data = [text dataUsingEncoding:NSUTF8StringEncoding];
          NSDictionary *message =
              [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
          if (![message isKindOfClass:[NSDictionary class]]) continue;
          dispatch_async(dispatch_get_main_queue(), ^{
            [host handleMessage:message];
          });
        }
      }
      free(line);
      dispatch_async(dispatch_get_main_queue(), ^{
        [application terminate:nil];
      });
    });

    [application run];
  }
  return 0;
}
