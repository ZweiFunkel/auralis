cmake_minimum_required(VERSION 3.18)
project(auralis_discord LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 17)

# Discord Social SDK (headers + the arm64 library from discord_partner_sdk.aar)
add_library(discord_partner_sdk SHARED IMPORTED)
set_target_properties(discord_partner_sdk PROPERTIES
  IMPORTED_LOCATION ${CMAKE_CURRENT_SOURCE_DIR}/lib/${ANDROID_ABI}/libdiscord_partner_sdk.so)

add_library(auralis_discord SHARED auralis_discord.cpp)
target_include_directories(auralis_discord PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/include)
target_link_libraries(auralis_discord discord_partner_sdk log)
