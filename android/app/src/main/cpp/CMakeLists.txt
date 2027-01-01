cmake_minimum_required(VERSION 3.22.1)
project("wbbridge")

add_library(native-lib SHARED node_bridge.cpp)

# nodejs-mobile headers: app/libnode/include/node
include_directories(${CMAKE_SOURCE_DIR}/../../../libnode/include/node)

add_library(libnode SHARED IMPORTED)
set_target_properties(libnode PROPERTIES
        IMPORTED_LOCATION ${CMAKE_SOURCE_DIR}/../jniLibs/${ANDROID_ABI}/libnode.so)

find_library(log-lib log)

target_link_libraries(native-lib libnode ${log-lib})
