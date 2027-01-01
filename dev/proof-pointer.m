// A real pointer and real keys for a proof's hidden window on a Mac (task P33.SS1.SH2.T1, from the trial of P33.SS1.SH1.T1).
// It is proof-window-helper.m, which keeps the window off the screen, with one thing more: the events written to the file
// named by HERDR_PROOF_EVENTS are given to that one window, a line each, in the window's own points from its top left:
//
//   move x y | down x y [cmd] | drag x y | up x y | rdown x y | rup x y | scroll x y <by> | key <name> [shift]
//
// `rdown` and `rup` are the right button; a drag is `down`, some `drag`, `up`; `scroll` turns the wheel by so many points, down
// the page for a number below 0. Keys: up down left right enter escape f10 home end
// and the letters and digits. What was given to which view is added to the file named by HERDR_PROOF_SAID, if there is one.
//
// The events take the path the system's own take from the view on: hit test, handlers, click. The step before it, in which
// the system chooses the window, is left out: a window nobody sees takes no click. The person's own pointer is not moved
// and no other window gets anything. dev/p33-menu-window.ts builds it and sends the lines (openPointerWindow).
#include "proof-window-helper.m"

static NSWindow *largest(void) {
  NSWindow *best = nil;
  for (NSWindow *w in [NSApp windows])
    if (w.contentView && (!best || w.frame.size.width * w.frame.size.height > best.frame.size.width * best.frame.size.height)) best = w;
  return best;
}

static void say(NSString *line) {
  const char *said = getenv("HERDR_PROOF_SAID");
  if (!said) return;
  NSFileHandle *o = [NSFileHandle fileHandleForWritingAtPath:@(said)];
  if (!o) {
    [line writeToFile:@(said) atomically:YES encoding:NSUTF8StringEncoding error:nil];
    return;
  }
  [o seekToEndOfFile];
  [o writeData:[line dataUsingEncoding:NSUTF8StringEncoding]];
  [o closeFile];
}

static NSInteger number = 1;

static void pointer(NSWindow *w, NSString *what, double x, double y, BOOL cmd) {
  NSDictionary<NSString *, NSNumber *> *types = @{
    @"move" : @(NSEventTypeMouseMoved),
    @"down" : @(NSEventTypeLeftMouseDown),
    @"drag" : @(NSEventTypeLeftMouseDragged),
    @"up" : @(NSEventTypeLeftMouseUp),
    @"rdown" : @(NSEventTypeRightMouseDown),
    @"rup" : @(NSEventTypeRightMouseUp),
  };
  NSNumber *known = types[what];
  if (!known) {
    say([NSString stringWithFormat:@"%@: no such event\n", what]);
    return;
  }
  NSEventType type = known.unsignedIntegerValue;
  NSPoint at = NSMakePoint(x, w.contentView.bounds.size.height - y);
  NSEvent *e;
  if (type == NSEventTypeRightMouseDown || type == NSEventTypeRightMouseUp) {
    // Herdr reads which button from the event's button number, and mouseEventWithType: always says 0, the left one. A CGEvent
    // carries the button. One made here names no window, so AppKit takes its place as it stands, turned over at the height
    // of the main screen: the window's own point is given, not the screen's.
    CGFloat high = NSScreen.screens.firstObject.frame.size.height;
    CGEventRef cg = CGEventCreateMouseEvent(NULL, type == NSEventTypeRightMouseDown ? kCGEventRightMouseDown : kCGEventRightMouseUp,
                                            CGPointMake(at.x, high - at.y), kCGMouseButtonRight);
    CGEventSetIntegerValueField(cg, kCGMouseEventClickState, 1);
    e = [NSEvent eventWithCGEvent:cg];
    CFRelease(cg);
  } else {
    BOOL held = type == NSEventTypeLeftMouseDown || type == NSEventTypeLeftMouseDragged;
    BOOL press = type == NSEventTypeLeftMouseDown || type == NSEventTypeLeftMouseUp;
    e = [NSEvent mouseEventWithType:type
                           location:at
                      modifierFlags:cmd ? NSEventModifierFlagCommand : 0
                          timestamp:[NSProcessInfo processInfo].systemUptime
                       windowNumber:w.windowNumber
                            context:nil
                        eventNumber:number++
                         clickCount:press ? 1 : 0
                           pressure:held ? 1.0 : 0.0];
  }
  // Straight to the view under the point: a window that ignores the mouse passes none of them on from sendEvent:.
  NSView *v = [w.contentView hitTest:[w.contentView.superview convertPoint:at fromView:nil]] ?: w.contentView;
  switch (type) {
    case NSEventTypeMouseMoved: [v mouseMoved:e]; break;
    case NSEventTypeLeftMouseDown: [v mouseDown:e]; break;
    case NSEventTypeLeftMouseDragged: [v mouseDragged:e]; break;
    case NSEventTypeLeftMouseUp: [v mouseUp:e]; break;
    case NSEventTypeRightMouseDown: [v rightMouseDown:e]; break;
    default: [v rightMouseUp:e];
  }
  say([NSString stringWithFormat:@"%@ %.0f %.0f: %@, button %ld\n", what, x, y, NSStringFromClass([v class]), (long)e.buttonNumber]);
}

static void wheel(NSWindow *w, double x, double y, int by) {
  NSPoint at = NSMakePoint(x, w.contentView.bounds.size.height - y);
  // As with the right button: made from a CGEvent, its place stands for the window's own.
  CGFloat high = NSScreen.screens.firstObject.frame.size.height;
  CGEventRef cg = CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitPixel, 1, by);
  CGEventSetLocation(cg, CGPointMake(at.x, high - at.y));
  NSEvent *e = [NSEvent eventWithCGEvent:cg];
  CFRelease(cg);
  NSView *v = [w.contentView hitTest:[w.contentView.superview convertPoint:at fromView:nil]] ?: w.contentView;
  [v scrollWheel:e];
  say([NSString stringWithFormat:@"scroll %.0f %.0f by %d: %@\n", x, y, by, NSStringFromClass([v class])]);
}

static void key(NSWindow *w, NSString *name, BOOL shift) {
  // The key's code and the character AppKit gives with it.
  NSDictionary<NSString *, NSArray *> *named = @{
    @"up" : @[ @126, @(NSUpArrowFunctionKey) ],
    @"down" : @[ @125, @(NSDownArrowFunctionKey) ],
    @"left" : @[ @123, @(NSLeftArrowFunctionKey) ],
    @"right" : @[ @124, @(NSRightArrowFunctionKey) ],
    @"enter" : @[ @36, @13 ],
    @"escape" : @[ @53, @27 ],
    @"f10" : @[ @109, @(NSF10FunctionKey) ],
    @"home" : @[ @115, @(NSHomeFunctionKey) ],
    @"end" : @[ @119, @(NSEndFunctionKey) ],
  };
  NSArray *k = named[name];
  if (!k && name.length != 1) {
    say([NSString stringWithFormat:@"key %@: no such key\n", name]);
    return;
  }
  NSString *text = k ? [NSString stringWithFormat:@"%C", (unichar)[k[1] unsignedShortValue]] : name;
  for (NSNumber *type in @[ @(NSEventTypeKeyDown), @(NSEventTypeKeyUp) ]) {
    NSEvent *e = [NSEvent keyEventWithType:type.unsignedIntegerValue
                                  location:NSZeroPoint
                             modifierFlags:shift ? NSEventModifierFlagShift : 0
                                 timestamp:[NSProcessInfo processInfo].systemUptime
                              windowNumber:w.windowNumber
                                   context:nil
                                characters:text
               charactersIgnoringModifiers:text
                                 isARepeat:NO
                                   keyCode:k ? [k[0] unsignedShortValue] : 0];
    NSResponder *to = w.firstResponder ?: w.contentView;
    if (type.unsignedIntegerValue == NSEventTypeKeyDown) [to keyDown:e]; else [to keyUp:e];
  }
  say([NSString stringWithFormat:@"key %@%@: %@\n", shift ? @"shift-" : @"", name, NSStringFromClass([w.firstResponder class])]);
}

static unsigned long long offset = 0;

static void pump(const char *path) {
  NSFileHandle *f = [NSFileHandle fileHandleForReadingAtPath:@(path)];
  if (!f) return;
  [f seekToFileOffset:offset];
  NSData *d = [f readDataToEndOfFile];
  [f closeFile];
  if (d.length == 0) return;
  NSString *text = [[[NSString alloc] initWithData:d encoding:NSUTF8StringEncoding] autorelease];
  // A line still being written waits for its end.
  NSRange last = [text rangeOfString:@"\n" options:NSBackwardsSearch];
  NSWindow *w = largest();
  if (last.location == NSNotFound || !w) return;
  text = [text substringToIndex:last.location + 1];
  offset += [text lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
  for (NSString *line in [text componentsSeparatedByString:@"\n"]) {
    NSArray<NSString *> *p = [line componentsSeparatedByString:@" "];
    if (p.count >= 2 && [p[0] isEqual:@"key"]) key(w, p[1], p.count > 2 && [p[2] isEqual:@"shift"]);
    else if (p.count >= 4 && [p[0] isEqual:@"scroll"]) wheel(w, p[1].doubleValue, p[2].doubleValue, p[3].intValue);
    else if (p.count >= 3) pointer(w, p[0], p[1].doubleValue, p[2].doubleValue, p.count > 3 && [p[3] isEqual:@"cmd"]);
  }
}

__attribute__((constructor)) static void beginPointer(void) {
  const char *path = getenv("HERDR_PROOF_EVENTS");
  if (!getenv("HERDR_PROOF_WINDOW") || !path) return;
  dispatch_source_t t = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_main_queue());
  dispatch_source_set_timer(t, dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC), 50 * NSEC_PER_MSEC, 10 * NSEC_PER_MSEC);
  dispatch_source_set_event_handler(t, ^{ @autoreleasepool { pump(path); } });
  dispatch_resume(t);
}
